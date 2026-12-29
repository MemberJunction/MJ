# @memberjunction/server-bootstrap

## 6.3.0-edge.7

### Minor Changes

- 567e89a: Add the metadata-driven `OpenAICompatibleLLM` driver inside `@memberjunction/ai-openai` (with `LLM.OpenAICompatible` configuration schema in `@memberjunction/ai`, `MJ: Credentials` + per-vendor `APIKeyEnvSuffix` resolution in `@memberjunction/ai-prompts` and `@memberjunction/aiengine`), and onboard **SubQ Savant 1.5** (`subq-savant-1.5`, 4M-token context window) under the `Subquadratic` vendor as its first metadata-driven user.
- 22fe5de: Upgraded the Communications workspace and supporting backend capabilities to the unified Communications compliance infrastructure:
  - **Communication Types, Engine & SendGrid**: Extended `CreateDomainAuthParams` with `AutomaticSecurity`, `CustomDkimSelector`, `CustomSpf`, and `Default`, updated `SendGridProvider` to forward all DNS provisioning options and map manual-security records (`mail_server`, `dkim`, `subdomain_spf`), and exposed `CommunicationLogID` on `MessageResult`.
  - **CoreActions (`Send To Audience`)**: Extended `SendToAudienceAction` and its metadata parameters to support `SendingEnvelope` + `MessagePayload` dispatch (`SenderID`, `PreferenceID`, `MessageClass`, `ChannelID`, `ProviderID`, `TemplateID`, `ExcludeSources`, `ScheduledAt`, `IsDryRun`, `DeliveryGuarantee`, `HTMLBody`) alongside redacted `PreviewRecipients` and compliance outcome outputs.
  - **MJCoreEntitiesServer (`MJJurisdictionMemberEntityServer`)**: Added server-side DAG integrity validation on `MJ: Jurisdiction Members` saves to prevent self-membership, duplicate edges, and multi-hop cycles.
  - **MJServer (`Communications.EraseEndpointPII`, `Communications.SendTestMessage`, `Communications.InspectJurisdiction`, `Communications.GetLogAggregates`, `Communications.TransitionPrincipalPreference`, Sending Domain DNS, Sandboxed Test Preview Routes)**: Exposed `Communications.EraseEndpointPII` (dry-run preview + live GDPR PII erasure), `Communications.SendTestMessage` (Preview, DryRun, and live single-recipient test sends with template rendering, optional FLS-projected Preview-as-Person hydration, automatic sandboxed preview unsubscribe/preference URLs, and optional compliance gate), `Communications.InspectJurisdiction` (authoritative transitive rollup, effective regimes, active rule counts, and quiet-hours IANA timezones), `Communications.GetLogAggregates` (server-side `count_only` aggregations for Monitor, Providers, and Bulk Runs), `Communications.TransitionPrincipalPreference` (atomic preference state transition + consent audit log write inside `RunInEntityTransaction`), non-mutating `preview` / `preview-<senderId>` token support on `/comms/unsubscribe/:token` and `/comms/preferences/:token` (returning allowlisted sender branding and static sample preferences without querying `MJ: Communication Preferences`), forwarded full DNS provisioning options in `Communications.CreateSendingDomain`, and added live DNS verification fallback (`VerifyDnsRecordsLive`) for custom/manual DNS records in `Communications.VerifySendingDomain`.
  - **Generic Communications (`@memberjunction/ng-communications`)**: Added `PreviewMode` test-send banner and simulated save/unsubscribe messaging to `CommsPreferenceCenterComponent` so test-send links render the real hosted preference center without mutating consent records.
  - **Explorer Dashboards (`Communication`)**: Upgraded New Message (with Audience vs. Single/Test Email mode and HTML body support), Monitor, Logs & Threads, Providers & Ingress (with Test Send modal), Templates (with Send Test Email modal), Bulk Runs, and Compliance & Admin (with full Sending Domains & DNS inline editor, provisioning options, custom DNS record CRUD, DMARC helper, copy buttons, validation error diagnostics, revoke confirmation modal, and Hybrid Jurisdictions & Hierarchy inspector with vanilla-form New/Edit links, parent/child membership management, transitive effective regimes/timezones rollup, and Gate Simulator handoff).
  - **Sending domain, erasure and audience-send hardening**: `MJCommunicationSendingDomainEntityServer` puts a saved sending domain back to `Pending` (clearing `VerifiedAt` and DNS record validation) when its domain name, provider, credential or provider domain ID changes; `Communications.VerifySendingDomain` and `Communications.CreateSendingDomain` refuse a `Revoked` domain, and live-DNS verification of hand-entered records is refused for a provider that issues its own domain-authentication records; `BaseEngine.StartLog` records `RecipientAddress`, and erasure also finds older classic-send logs by the `To` value in `MessageContent`; a templated `SendToAudience` loads and stores only the record fields its template references; Communication tabs embedded in the shell ignore other tabs' query-param changes.
  - **Sending domain status rules and reinstate**: `MJCommunicationSendingDomainEntityServer` now refuses a save that creates or changes a row to `Verified` outside `Communications.VerifySendingDomain`, refuses any change to a `Revoked` row, resets a row to `Pending` when its DNS records change, and clears a provider domain ID left over from a changed domain name, provider or credential. Added `Communications.ReinstateSendingDomain` (Communications admins only), which moves a `Revoked` domain back to `Pending` with its earlier verification and provider domain ID cleared, and a Reinstate action in the Sending Domains tab; settings and DNS records of a revoked domain are locked there. `Communications.DeleteSendingDomain` reports success for a domain that is already revoked.

- ab2d896: Add unified OS notification L0 contract (`IOSNotificationHostAdapter`), `MJ: User Push Devices` schema and `Push` notification channel columns (SQL Server + PostgreSQL parity), and `NotificationEngine` push/desktopOS dispatch:
  - **`@memberjunction/interactive-component-types`**: Publish framework-free L0 `IOSNotificationHostAdapter` contract (`GetPermissionState`, `RequestPermission`, `Show`, `Dismiss`, `SetBadgeCount`, `OnClick`), payload/deep-link/action types, badge normalization, and runtime type guards.
  - **Schema & Metadata (SQL Server + PostgreSQL parity)**: Add `MJ: User Push Devices` entity (`UserID`, `Platform`, `Provider`, `DeviceToken`, `SubscriptionData`, `InstallationID`, `DeviceName`, `AppSlug`, `IsActive`, `LastSeenAt`, `LastError`, `LastErrorAt`), `UserNotificationType.DefaultPush`, `UserNotificationPreference.PushEnabled`, and `ScopedNotificationConfig.Push` (with `pg-migrate-v2` baked CodeGen PG counterpart). Seed declarative metadata for `Push` base message type, `Expo Push` communication provider, self-only RLS permissions and `AllowCaching: false` / `NotCloneable` protection on `MJ: User Push Devices`, and generated ORM/GraphQL/Angular form artifacts.
  - **`@memberjunction/notifications` & `@memberjunction/communication-expo-push` & `@memberjunction/server`**: Extend `NotificationEngine` and `ScopedNotificationConfigResolver` with the `push` channel and a `desktopOS` dispatcher hook; load active `MJ: User Push Devices` scoped to the recipient (with graceful fallback to legacy `MJ: User Settings` `mobile.pushDeviceToken`), dispatch via `Expo Push`, and automatically deactivate devices (`IsActive = false`) and record `LastError` on `DeviceNotRegistered` receipts.

- 44f9588: Add Contract 1 (`B/S-1`) up-front additive schema and `JSONType` sweep for Unified MJ Testing, Replay, Live AI Canaries, and Harbor Interoperability:
  - Add `SplitTestRunObservation` and `SplitTestRunScore` tables with `ServerOperationOnly` write authority, fenced `ClaimToken`/`ClaimedAt` lease columns, `CHECK (IsPrimarySubjectObservation = 0 OR ExposedAt IS NOT NULL)`, filtered unique and composite query indexes, and dual-dialect RLS filters bound via `MJ: Entity Permissions`.
  - Add nullable `EvaluatedDenominator` to `SplitTestSnapshot` and nullable `Configuration` columns to `SplitTestSnapshot`, `SplitTestAssignment`, `TestRun`, `TestRunFeedback`, and `TestRunOutput`, with a matching `pg-migrate-v2` PostgreSQL migration (`migrations-pg/v6/`).
  - Extend existing `JSONType` definitions (`ITestConfiguration`, `ISplitTestConfiguration`, `ISplitTestVariantConfiguration`, `ISplitTestGoalConfiguration`) and add the 10 new `JSONType` definitions covering all 14 evaluation and canary entities.
  - Add a minimal read-only Run Observations grid section to the custom `MJ: Split Tests` Explorer form.

- 6365e92: Add Contract A Slice A/S-1 of the Unified MJ Testing & Evaluation Epic: deterministic Run Tape types and builder with SHA-256 digest provenance, keyset-paginated agent step loading, configurable PII scrubber (including object keys and stringified JSON) with post-scrub verification, zero-side-effect `ReplayInterpreter` and `RecordedReplayDriver` (strict pure-oracle allowlist, `Data` output type with `artifactKind: 'Tape'`, and declarative `Recorded Replay` test type metadata), `Testing.InspectEvidence` `BaseRemotableOperation` (magic-link disallowed, explicit entity read authorization, fail-closed `GetScopeResourceIds()`, and FLS projection) registered in both `ServerBootstrap` and `ServerBootstrapLite`, and the standalone L1/L2 `<mj-run-tape-viewer>` Angular widget using semantic `--mj-*` tokens, `mjButton`, and `UserInfoEngine.Instance` preference persistence.
- bdedecb: Add the Guided Tours framework primitive (Phases 0–3) and extract `@memberjunction/graph` as a standalone zero-dependency graph engine.
  - **`@memberjunction/graph`**: Extract generic DAG/state-machine traversal (`IGraphRepository`, `FindEligibleNodes`, `EvaluateOutgoingEdges`, `IsJoinSatisfied`, `DetectCycle`), topological/reachability/dominator algorithms, and pure Sugiyama layered layout (`LayoutGraphNodes`, `RankGraphNodes`, `GraphLayoutBounds`) from `@memberjunction/ai-core-plus` into a standalone L0 package shared by Flow agents, TaskGraph, and Guided Tours.
  - **Guided Tours schema, JSONTypes & Remote Operations**: Add the 14-table Guided Tours schema (`Tour`, `TourVersion`, `TourStep`, `TourStepPath`, `TourStepType`, `TourTrigger`, `TourPrerequisite`, `TourSurface`, `TourSurfaceTour`, `LearningPath`, `LearningPathTour`, `TourRun`, `TourRunStep`, `TourOverride`), strongly typed `Configuration` / `Anchor` / `Completion` / `Goal` / `Prepare` / `LaunchPolicy` / `Definition` `JSONType` interfaces, and 5 `Tours.*` Remote Operations (`RecordEvents`, `EvaluatePredicates`, `GetSurfaceTours`, `ClaimGuestRuns`, `PublishTour`).
  - **`@memberjunction/tours-runtime` & `TourEngine`**: Add the pure TypeScript `TourSession` runtime with pluggable step logic (`Spotlight`, `Action`, `Modal`, `Banner`, `Beacon`, `Choice`, `Media`, `AskAgent`, `EmbeddedComponent`), 13 anchor strategies, 10 completion checks, 7 smart triggers, eligibility & interruption-budget chain, `Visual` / `Verify` / `Recorder` directors, `TourAgentToolkit`, and `TourEngine` client metadata/progress cache with optimistic run overlays.
  - **`@memberjunction/ng-tours` & `<mj-tour-host>` web element**: Add Light DOM tour overlays isolated via `@layer mj-tours-defaults` + `mjt-` classes + `--mj-z-tour-*` tokens, SVG `evenodd` spotlight cutout, `SiblingInertManager` / `TourFocusManager` (including `ArrowLeft`/`ArrowRight` navigation), runtime `ComponentSpec` interactive steps (`<mj-react-component>`), and a two-stage standalone `<mj-tour-host>` custom element (`mj-tours.js` shell + lazy `mj-tours-session.js` + split step chunks).
  - **`@memberjunction/tours-server` & shared embed sessions**: Add `MJTourEntityServer` / `MJTourStepEntityServer` / `MJTourVersionEntityServer` immutability & canonical SHA-256 snapshotting, server predicates, Remote Operations (with automatic initial v1 snapshotting on first run and `UI`-role ownership enforcement), Actions, `TourSurface` (`ts_*`) guest session support in `WidgetSessionService` with RV4 guest-to-user claim and RV5 erasure, 36 core shipped tours (155 steps), 2 interactive `ComponentSpec` tour widgets, 11 learning paths, and deterministic server integration bundle `IT244` (`guided-tours`).
  - **MJ Explorer, Tour Studio, Embedded Sage (`Chrome="bar"`) & `tour-anchors` check**: Integrate `ExplorerTourHost`, shell User Menu Tours & Learning Paths launcher, Omnibar tour search & `"how do I"` signal, 4-tab `TourStudioDashboard`, compact `Chrome="bar"` mode on `<mj-realtime-session-overlay>` & `<mj-realtime-widget>` gated behind `Tours.SageVoiceGuide.Enabled` (default `false`), headless `TourChannel` driving verbs (`highlight`, `selectChoice`, `advanceStep`, `goBack`, `demonstrateStep`) with a 3-tier safety gate, `FormAnchorNavigator`, and the `tour-anchors` static standards check.

- 786c6fe: Add the Postmark communication provider (`@memberjunction/communication-postmark`) as a peer of SendGrid, including outbound email sending (`POST /email`), DryRun support, inbound webhook subscription management and inline JSON parsing, outbound event webhook authentication and normalization, sending domain authentication (DKIM, Return-Path, and DMARC verification), suppression removal, MJServer inbound routing, ServerBootstrap registration, dashboard icon/color mappings, and declarative Postmark provider and credential-type metadata.

  Postmark inbound email is always treated as sender-unverified (`SenderAuthVerified = false`): Postmark supplies no tamper-proof `Authentication-Results` header, so none is trusted.

  Cross-provider changes in `@memberjunction/server` that apply to every communication provider, not only Postmark:
  - The inbound (`/comms/inbound/...`) and event-webhook (`/comms/webhooks/...`) routes now answer with the provider's `SuggestedResponseStatus` when it is 2xx instead of a fixed `202` (for example `200` for SendGrid/Twilio inbound, `204` for Gmail push).
  - Sending-domain operations for a domain linked to a credential set `disableEnvironmentFallback: true`, so a credential missing its key fails instead of silently using the deployment-wide environment key.
  - Webhook request headers are no longer stored in `comms.activity` work-queue payloads for dynamically resolved providers.
  - The event-webhook route loads `CommunicationEngine` on first use instead of answering 404 while the engine is cold.

  `@memberjunction/communication-types` adds the optional `CreateDomainAuthParams.ExistingProviderDomainID`.

### Patch Changes

- bc3a0b8: Adopt synchronous `defuddle` (`^0.19.13`) backed by `linkedom` (`^0.18.15`) for selector-free HTML main-content extraction (#7825, #7826):
  - **`@memberjunction/core-actions`**: Update `TransformHtml` to run synchronous `new Defuddle(document, { url, useAsync: false }).parse()` on `linkedom` when `ExtractMainContent: true`, falling back to the legacy selector cascade when output is empty or under 100 trimmed characters on a non-trivial body; preserve all raw `<title>`/`<meta>`/`canonical` metadata keys and layer normalized `author`, `published`, `siteName`, and `description` (preferring structured `<meta>`/OpenGraph/JSON-LD) while keeping `ExtractMainContent: false` output unchanged; pass `Url` from `WebPageContentAction.processHtml()`; opt `SummarizeContentAction` into `ExtractMainContent: true`.
  - **`@memberjunction/ai-segmentation`**: Add optional `URL?: string` to `ContentCleaningParams` (keeping `BaseContentCleaner.CleanCore()` 100% synchronous) and register opt-in `AutoHtmlContentCleaner` (`'AutoHtml'`) using synchronous `defuddle` + `linkedom` with fallback to `HtmlContentCleaner`.
  - **`@memberjunction/content-pipeline`**: Forward the item's HTTP(S) `record.Identity.EphemeralID` into `ContentCleaningParams.URL` in `SegmentStage.clean()`.
  - **`@memberjunction/server-bootstrap`**: Regenerate `mj-class-registrations.ts` so `AutoHtmlContentCleaner` is registered for `ClassFactory` resolution.

- c4d4cf1: Implement Contract B Slice B/S-2 for live production AI canary experiments:
  - Add browser-safe `IAIExperimentInterceptor` contract, `AIExperimentContextManager`, `AIExperimentInterceptorRegistry`, origin-exclusion helpers, and error-code sanitization to `@memberjunction/ai-core-plus` (100% model-agnostic, zero hardcoded models).
  - Instrument root `AgentRunner.RunAgent()` and `AIPromptRunner.ExecutePrompt()` to invoke the optional interceptor cleanly (preserving normal behavior when absent, excluding nested/child/test executions, and swallowing telemetry failures without blocking production AI runs).
  - Install `NodeAsyncAIExperimentContextTracker` (`AsyncLocalStorage`) and `ServerAIExperimentInterceptor` in `@memberjunction/server` with authoritative `BypassCache: true` kill-switch checks and `ServerOperationScopeManager.Instance.RunWithAuthority(...)` for all `MJ: Split Test Run Observations` writes.
  - Register `Testing.CreateCanaryDraft` and `Testing.ControlCanary` as `BaseRemotableOperation` classes in `@memberjunction/server` (`DisallowMagicLinkScope: true`, explicit `Authorize()`, fail-closed `GetScopeResourceIds()`, zero custom GraphQL resolvers).

- 40f3897: Fall back from `NULL` or `0` `TotalCostRollup` to `TotalCost` in `RecordProcessExecutor.buildSpendCeilingGate` (`SUM(COALESCE(NULLIF(TotalCostRollup, 0), TotalCost, 0))`) so standalone `AgentRunner` runs (which leave `TotalCostRollup` null outside `TaskGraph`) are counted toward the per-UTC-day spend ceiling on both SQL Server and PostgreSQL, add live integration check `record-process.AP12`, and regenerate `@memberjunction/server-bootstrap`'s class-registration manifest to align chunk boundaries after PR #7981.
- 93be090: Regenerate the class-registration manifests after #8062. Only the order and grouping of the registrations change; every manifest registers the same classes as before.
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
- Updated dependencies [5e2c67a]
- Updated dependencies [820e9c0]
- Updated dependencies [ab2d896]
- Updated dependencies [5746490]
- Updated dependencies [931edf2]
- Updated dependencies [bc3a0b8]
- Updated dependencies [b9e6492]
- Updated dependencies [8edf32e]
- Updated dependencies [f7ef7ab]
- Updated dependencies [f598ef7]
- Updated dependencies [99824b9]
- Updated dependencies [38d7d9e]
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
- Updated dependencies [36b6066]
- Updated dependencies [f3daadc]
- Updated dependencies [6866395]
- Updated dependencies [a2621b5]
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
- Updated dependencies [0205a1a]
- Updated dependencies [786c6fe]
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [42f4c6a]
- Updated dependencies [838602d]
- Updated dependencies [5d0e278]
- Updated dependencies [f64e92d]
- Updated dependencies [5b7ece6]
- Updated dependencies [e2c3f43]
- Updated dependencies [40f3897]
- Updated dependencies [c4c466c]
- Updated dependencies [ae3ac16]
- Updated dependencies [52d9ee3]
- Updated dependencies [22ac2f9]
- Updated dependencies [dc2c3ae]
- Updated dependencies [ae0b66c]
- Updated dependencies [40b434c]
- Updated dependencies [f122ec3]
- Updated dependencies [65c2745]
- Updated dependencies [c7a508c]
- Updated dependencies [29987c6]
- Updated dependencies [d374cd5]
- Updated dependencies [87740c8]
- Updated dependencies [4c12d95]
- Updated dependencies [8dfd21b]
- Updated dependencies [b50a69f]
- Updated dependencies [37c0a91]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/ai-gemini@6.3.0-edge.7
  - @memberjunction/ai-openai@6.3.0-edge.7
  - @memberjunction/ai-provider-bundle@6.3.0-edge.7
  - @memberjunction/core-entities@6.3.0-edge.7
  - @memberjunction/ai-prompts@6.3.0-edge.7
  - @memberjunction/ai-core-plus@6.3.0-edge.7
  - @memberjunction/ai-agent-harness@6.3.0-edge.7
  - @memberjunction/ai-engine-base@6.3.0-edge.7
  - @memberjunction/task-graph@6.3.0-edge.7
  - @memberjunction/server@6.3.0-edge.7
  - @memberjunction/ai-vector-dupe@6.3.0-edge.7
  - @memberjunction/clustering-engine@6.3.0-edge.7
  - @memberjunction/core-entities-server@6.3.0-edge.7
  - @memberjunction/generic-database-provider@6.3.0-edge.7
  - @memberjunction/core-actions@6.3.0-edge.7
  - @memberjunction/content-pipeline@6.3.0-edge.7
  - @memberjunction/search-engine@6.3.0-edge.7
  - @memberjunction/ai-agents@6.3.0-edge.7
  - @memberjunction/communication-types@6.3.0-edge.7
  - @memberjunction/communication-engine@6.3.0-edge.7
  - @memberjunction/communication-sendgrid@6.3.0-edge.7
  - @memberjunction/computer-use-engine@6.3.0-edge.7
  - @memberjunction/communication-expo-push@6.3.0-edge.7
  - @memberjunction/feature-pipelines@6.3.0-edge.7
  - @memberjunction/ai-segmentation@6.3.0-edge.7
  - @memberjunction/actions@6.3.0-edge.7
  - @memberjunction/ai-agent-manager@6.3.0-edge.7
  - @memberjunction/split-tests@6.3.0-edge.7
  - @memberjunction/testing-engine@6.3.0-edge.7
  - @memberjunction/database-designer-core@6.3.0-edge.7
  - @memberjunction/templates@6.3.0-edge.7
  - @memberjunction/predictive-studio@6.3.0-edge.7
  - @memberjunction/codegen-lib@6.3.0-edge.7
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.7
  - @memberjunction/ai-cloudflare@6.3.0-edge.7
  - @memberjunction/ai-inception@6.3.0-edge.7
  - @memberjunction/ai-openrouter@6.3.0-edge.7
  - @memberjunction/ai-systemone@6.3.0-edge.7
  - @memberjunction/rubrics@6.3.0-edge.7
  - @memberjunction/integration-engine@6.3.0-edge.7
  - @memberjunction/tours-runtime@6.3.0-edge.7
  - @memberjunction/tours-server@6.3.0-edge.7
  - @memberjunction/work-queue-engine@6.3.0-edge.7
  - @memberjunction/testing-integration@6.3.0-edge.7
  - @memberjunction/communication-postmark@6.3.0-edge.7
  - @memberjunction/record-set-processor@6.3.0-edge.7
  - @memberjunction/scheduling-engine@6.3.0-edge.7
  - @memberjunction/scheduling-actions@6.3.0-edge.7
  - @memberjunction/encryption@6.3.0-edge.7
  - @memberjunction/ai-vertex@6.3.0-edge.7
  - @memberjunction/ai-azure@6.3.0-edge.7
  - @memberjunction/ai-groq@6.3.0-edge.7
  - @memberjunction/ai-cerebras@6.3.0-edge.7
  - @memberjunction/ai-anthropic@6.3.0-edge.7
  - @memberjunction/ai-bedrock@6.3.0-edge.7
  - @memberjunction/ai-reranker@6.3.0-edge.7
  - @memberjunction/remote-browser-selfhost@6.3.0-edge.7
  - @memberjunction/database-designer-actions@6.3.0-edge.7
  - @memberjunction/ai-form-builder@6.3.0-edge.7
  - @memberjunction/feature-pipelines-engine@6.3.0-edge.7
  - @memberjunction/tag-engine-base@6.3.0-edge.7
  - @memberjunction/ai-recommendations-rex@6.3.0-edge.7
  - @memberjunction/ai-bridge-livekit@6.3.0-edge.7
  - @memberjunction/ai-bridge-ringcentral@6.3.0-edge.7
  - @memberjunction/ai-bridge-teams@6.3.0-edge.7
  - @memberjunction/ai-bridge-twilio@6.3.0-edge.7
  - @memberjunction/ai-bridge-vonage@6.3.0-edge.7
  - @memberjunction/ai-bridge-server@6.3.0-edge.7
  - @memberjunction/remote-browser-server@6.3.0-edge.7
  - @memberjunction/ai-vectors-memory@6.3.0-edge.7
  - @memberjunction/ai-vectors-memory-server@6.3.0-edge.7
  - @memberjunction/ai-vectors-pinecone@6.3.0-edge.7
  - @memberjunction/ai-vectors-qdrant@6.3.0-edge.7
  - @memberjunction/ai-vectors-sqlserver@6.3.0-edge.7
  - @memberjunction/ai-vectors-pgvector@6.3.0-edge.7
  - @memberjunction/video-studio@6.3.0-edge.7
  - @memberjunction/actions-apollo@6.3.0-edge.7
  - @memberjunction/actions-base@6.3.0-edge.7
  - @memberjunction/actions-bizapps-accounting@6.3.0-edge.7
  - @memberjunction/actions-bizapps-crm@6.3.0-edge.7
  - @memberjunction/actions-bizapps-formbuilders@6.3.0-edge.7
  - @memberjunction/actions-bizapps-lms@6.3.0-edge.7
  - @memberjunction/actions-bizapps-social@6.3.0-edge.7
  - @memberjunction/actions-content-autotag@6.3.0-edge.7
  - @memberjunction/actions-peopledatalabs@6.3.0-edge.7
  - @memberjunction/action-runtime-host@6.3.0-edge.7
  - @memberjunction/archiving-action@6.3.0-edge.7
  - @memberjunction/archiving-engine@6.3.0-edge.7
  - @memberjunction/auth-providers@6.3.0-edge.7
  - @memberjunction/entity-communications-base@6.3.0-edge.7
  - @memberjunction/communication-ms-graph@6.3.0-edge.7
  - @memberjunction/content-autotagging@6.3.0-edge.7
  - @memberjunction/diagnostics-server@6.3.0-edge.7
  - @memberjunction/doc-utils@6.3.0-edge.7
  - @memberjunction/external-data-sources@6.3.0-edge.7
  - @memberjunction/external-data-source-databricks@6.3.0-edge.7
  - @memberjunction/external-data-source-mongodb@6.3.0-edge.7
  - @memberjunction/external-data-source-mysql@6.3.0-edge.7
  - @memberjunction/external-data-source-oracle@6.3.0-edge.7
  - @memberjunction/external-data-source-postgres@6.3.0-edge.7
  - @memberjunction/external-data-source-sqlserver@6.3.0-edge.7
  - @memberjunction/external-data-source-snowflake@6.3.0-edge.7
  - @memberjunction/health@6.3.0-edge.7
  - @memberjunction/integration-actions@6.3.0-edge.7
  - @memberjunction/data-context-server@6.3.0-edge.7
  - @memberjunction/queue@6.3.0-edge.7
  - @memberjunction/storage@6.3.0-edge.7
  - @memberjunction/meeting-providers@6.3.0-edge.7
  - @memberjunction/messaging-adapters@6.3.0-edge.7
  - @memberjunction/excel-addin-server@6.3.0-edge.7
  - @memberjunction/react-linter@6.3.0-edge.7
  - @memberjunction/record-cloning-base@6.3.0-edge.7
  - @memberjunction/record-cloning@6.3.0-edge.7
  - @memberjunction/record-comparison@6.3.0-edge.7
  - @memberjunction/rubrics-base@6.3.0-edge.7
  - @memberjunction/scheduling-engine-base@6.3.0-edge.7
  - @memberjunction/server-extensions-core@6.3.0-edge.7
  - @memberjunction/web-search-engine@6.3.0-edge.7
  - @memberjunction/work-queue-samples@6.3.0-edge.7
  - @memberjunction/work-queue-server@6.3.0-edge.7
  - @memberjunction/esignature@6.3.0-edge.7
  - @memberjunction/geo-core@6.3.0-edge.7
  - @memberjunction/ai-assemblyai@6.3.0-edge.7
  - @memberjunction/ai-betty@6.3.0-edge.7
  - @memberjunction/ai-betty-bot@6.3.0-edge.7
  - @memberjunction/ai-blackforestlabs@6.3.0-edge.7
  - @memberjunction/ai-cli-harnesses@6.3.0-edge.7
  - @memberjunction/ai-cohere@6.3.0-edge.7
  - @memberjunction/ai-deepinfra@6.3.0-edge.7
  - @memberjunction/ai-elevenlabs@6.3.0-edge.7
  - @memberjunction/ai-fireworks@6.3.0-edge.7
  - @memberjunction/ai-heygen@6.3.0-edge.7
  - @memberjunction/ai-huggingface@6.3.0-edge.7
  - @memberjunction/ai-inworld@6.3.0-edge.7
  - @memberjunction/ai-lmstudio@6.3.0-edge.7
  - @memberjunction/ai-llamacpp@6.3.0-edge.7
  - @memberjunction/ai-local-embeddings@6.3.0-edge.7
  - @memberjunction/ai-minimax@6.3.0-edge.7
  - @memberjunction/ai-mistral@6.3.0-edge.7
  - @memberjunction/ai-ollama@6.3.0-edge.7
  - @memberjunction/ai-siliconflow@6.3.0-edge.7
  - @memberjunction/ai-zhipu@6.3.0-edge.7
  - @memberjunction/ai-xai@6.3.0-edge.7
  - @memberjunction/diagnostics@6.3.0-edge.7
  - @memberjunction/esignature-docusign@6.3.0-edge.7
  - @memberjunction/esignature-dropboxsign@6.3.0-edge.7
  - @memberjunction/esignature-pandadoc@6.3.0-edge.7
  - @memberjunction/dynamic-packages@6.3.0-edge.7

## 6.3.0-edge.6

### Minor Changes

- e8f3172: Add AI Configuration ranked vendor preference (`VendorPreferenceOrder`, `VendorPreferenceMode`, and `OverridePinnedVendors` with `ParentID` inheritance), keyless/explicit-opt-in LLM driver capabilities (`RequiresAPIKey`, `RequiresExplicitVendorOptIn`), the `@memberjunction/ai-cli-harnesses` provider package for local CLI subscription harnesses (Antigravity CLI, Claude Code CLI, Codex CLI, Grok Build CLI) with immediate vendor-level failover to cloud APIs, corresponding declarative AI metadata, server bootstrap registrations, and deterministic integration test bundle `IT239` (`ai-config-vendor-ranking`).
- 9455f9c: Add scalable clustering capabilities for MemberJunction (#6543):
  - **Deterministic seeding, sampled silhouette & Auto-K** (`@memberjunction/ai-vectors-memory`, `@memberjunction/clustering-engine`): seeded Mulberry32 PRNG across K-Means++, DBSCAN tie-breaking, Elbow/Silhouette `SuggestK`, X-Means BIC splitting (`AutoK`), bounded sampled silhouette evaluation (`SilhouetteSampled`), and per-stage latency instrumentation (`StageTimingsMs`).
  - **Pluggable cluster driver seam** (`@memberjunction/clustering-engine`, `@memberjunction/server-bootstrap`, `@memberjunction/server-bootstrap-lite`): `IClusterAlgorithmDriver` / `BaseClusterAlgorithm` registered via `ClassFactory`, default `InProcessClusterDriver`, automatic driver selection by config and corpus size, and regenerated server bootstrap class manifests.
  - **Large-corpus streaming & remote e-means driver** (`@memberjunction/clustering-engine`): keyset-paged `AfterKey` `StreamVectors` on `EntityDocumentVectorSource`, L2 cosine normalization (`VectorNormalization`), bounded reservoir sampling (`StreamingSampling`), sampled UMAP projection (`UmapSampleSize`), centroid-nearest representative selection, `RemoteEMeansClusterDriver` with SSRF/redirect protections, and optional standalone Python Faiss e-means service (`packages/AI/Clustering/services/emeans/`).
  - **API & Action wiring** (`@memberjunction/server`, `@memberjunction/core-actions`): expose optional `AutoK`, `Seed`, `SilhouetteSampleSize`, `UmapSampleSize`, `MaxVectors`, and `DriverKey` on `RunClusterAnalysis` GraphQL mutation and `AutoK`, `Seed`, `MaxVectors`, and `DriverKey` on the `Run Cluster Analysis` action while preserving small-corpus defaults.

- 8c2b191: Record what a connector did during each sync run and store it on the run row.
  - `ConnectorRunRecorder` and `ClassifyFailureCause` collect the HTTP calls, the result of each object and the schema drift of one run, and give each failure one cause (credential, vendor, configuration, platform, connector or unknown), so that a failure rate can show the part that the connector is responsible for.
  - The integration engine makes one recorder for each sync run. It records each object and direction, including an object whose sync throws, and returns the summary as `SyncResult.Analytics`.
  - `BaseRESTIntegrationConnector.AttachRunRecorder` records each HTTP call of a REST connector: status, response time, retries and `Retry-After` headers.
  - New column `CompanyIntegrationRun.AnalyticsJSON` (typed as `IConnectorRunAnalytics`) holds the summary. The engine writes it when the run ends, and when the run fails, with the cause of the failure. It holds no URL, no record ID, no query text and no record data. The summary itself stays on the install. With consent, the share layer sends rows made from it (one row for each run), as `docs/telemetry-shareable-schema.md` describes in "Connector runs".
  - New package `@memberjunction/ng-integration-analytics`: functions that turn `AnalyticsJSON` into table rows and totals, the access rule, and two widgets (`mj-connector-run-table`, `mj-connector-run-detail`).
  - New "Connector analytics" page in the Integrations app. It shows the runs that have a summary, with filters for integration and date range, the connector success rate, and the detail of one run (HTTP status counts, retries, response times, one row for each object, undeclared fields and objects). Only Owner users and users with the `Diagnostics: Run Sessions` or `System Administrator` authorization see the runs.
  - Shared telemetry can carry the metadata IDs of integrations, integration objects and integration object fields, and the new `Integration` telemetry category.
  - New tables `TelemetryConfig`, `TelemetryWatermark`, `TelemetryOutboundQueue` and `TelemetryAuditLog` hold the telemetry consent tier, the last window sent for each section, the signed packages waiting to be sent and one audit row for each delivery attempt. New credential type `Telemetry Signing Key`, authorization `Telemetry: Manage Consent` and API scopes `telemetry` and `telemetry:manage`.
  - Run records also hold the connector version and the trigger of the run (`Scheduled`, `Manual` or `Webhook`).
  - The share layer has payload providers. Each provider adds one section of tables to the package. The first provider adds the `ConnectorRuns` section: tables `Runs`, `Objects` and `MissingFields`.
  - New Blue Cypress product sink. It sends signed packages to the Blue Cypress receiver.
  - New hourly scheduled job `Telemetry Share`. It builds, queues and sends the packages. It ships `Disabled`. Selecting a consent tier other than `Off` turns it on. When the environment variables `MJ_TELEMETRY_SHARE_TIER`, `MJ_TELEMETRY_INSTALL_ID` and `MJ_TELEMETRY_SIGNING_KEY` are set, they give the consent and it cannot be set on the install. At server start, the server applies that consent and sets the job status to match.
  - New consent store and two remote operations, `Telemetry.GetConsent` and `Telemetry.SetConsent`, that read and set the consent tier. After the caller is authorized, they read and write as the system user. A tier change saves the tier and the job status in one transaction.
  - Only the server's own telemetry code writes the telemetry tables, as the system user. Server entity classes in `@memberjunction/core-entities-server` refuse other writers, audit rows cannot be updated or deleted, and only one config row can exist. The `UI` role does not read the config, queue or audit log rows.
  - The send job checks each queued package against its stored SHA-256 and its schemas before it signs it, and does not send a package that fails. The receiver address must be https (http only for localhost, 127.0.0.1 and ::1). `MJ_TELEMETRY_ENDPOINT_URL` sets the address in place of the config row.
  - Sending starts at consent time: when the tier rises, each section that the new tier includes starts at the time of the change, so nothing recorded before consent is sent. Connector versions are sent as major.minor.patch only.
  - New "Telemetry sharing" page in Admin > Monitoring. It shows the consent tier and lets an administrator change it.
  - New "Preview what sharing sends" button on the Connector analytics page. It shows the connector rows that sharing would send.

- 1f4ce82: Documents keep their structure through the content pipeline, and agents can navigate it.
  - **Pages and headings survive extraction.** PDF text keeps its pages (joined by a form feed) and a trustworthy bookmark outline becomes Markdown headings (`ParsePdfPages`, `BuildStructuredPdfText`, `AssessPdfOutline`); Word keeps headings, lists and tables (`ParseWordToStructuredText`). Set `PreserveStructure: false` in the extractor options for the old flat text.
  - **Page-aware chunks.** Segments are split at page breaks, so no chunk crosses a page and each chunk records its `PageNumber`. With no segmenter configured, Segment splits headed text by structure and paged text by page; HTML is split by its headings.
  - **Outlines, section reading, and automatic search hints.** `BuildDocumentOutline`, `LoadDocumentOutline` and `ReadDocumentSection` in `@memberjunction/content-pipeline-base` turn an item's chunks into a numbered section tree with heading paths and page ranges and read it as the calling user. New actions `Get Document Outline` and `Read Document Section` expose them to agents and are granted to the Research, Database Research and File Research agents. `Search` and `Scoped Search` automatically attach optional advisory `DocumentOutline` hints on hits from long/multi-section documents (handling IS-A subtypes and explicit-metadata vector hits, skipped under `Audience`, fail-soft) while leaving the call decision to the agent.
  - **Section summaries (opt-in, status-driven stage).** Added `SummaryStatus` and `LastSummarizedAt` columns (SQL Server + PostgreSQL) on `MJ: Content Item Chunks`, pluggable `BaseSectionSummarizer` contract and layered `ResolveSectionSummaryConfig` in `@memberjunction/content-pipeline-base`, and `@RegisterClass(BaseSectionSummarizer, 'ManagedPrompt')` `ManagedPromptSectionSummarizer`. `SegmentStage` leaves `SummaryStatus` `NULL` unless `SectionSummaries.Enabled` is `true`, in which case headed chunks start `'Pending'`; `SectionSummaryStage` (`StatusField = 'SummaryStatus'`) writes `Description` + `LastSummarizedAt` on each section's first chunk and settles continuation/short/empty chunks to `'Skipped'`; `Content Pipeline — Section Summary` polls `(SummaryStatus = 'Pending') AND (DeleteStatus IS NULL) AND (RetryAfter IS NULL OR RetryAfter <= GETUTCDATE())`.
  - **Per-content-source Document Structure graphs.** A new derived `Contains` edge type and `EnsureContentSourceDocumentStructureGraph` (`@memberjunction/content-pipeline`) provision per-content-source (or multi-source) `Knowledge` graphs walking item → sections → subsections from `ContentItemID` and `ParentChunkID` so graph permissions follow source ownership. `ForeignKeyEdgeProvider` gains `ExtraFilter` and cross-dialect parent-entity `ScopeFilter` (`ForeignKeyScopeFilter`).
  - Graph extraction now gets each chunk's full heading path ("Policies > Retention") instead of only its nearest heading.

- 5f53d0e: Add generic signed LiveKit webhook route (`ApiRoute('/livekit/webhook')`), idempotent `egress_ended` recording registration, Redis and LiveKit Egress Docker Compose stack parity, dual-DB `LiveKitRoomRegistry` optimistic CAS coordination across MJAPI instances, compact `mj.turn` participant attribute pushes, and cross-instance `StopLiveKitAgentRoomSession` authorization enforcement.
- 434a681: Add Wave 1 Marketing Core Primitives & MJ Pages schema, declarative metadata, PostgreSQL parity migration, and generated ORM/GraphQL/Explorer artifacts covering Brand Core (`Brand`, `BrandKitVersion`, additive `BrandKit`/`BrandKitAsset`/`CommunicationSender`/`Theme`/`Graph` links), Shared Public Layer (`PublicEndpoint`, `MagicLinkInvite.RedirectPathTemplate`), Anonymous Visitors & High-Throughput Engagement Events (`Visitor`, `EngagementEvent`), Core Split Tests (`SplitTestGroup`, `SplitTest`, `SplitTestVariant`, `SplitTestAssignment`, `SplitTestGoal`, `SplitTestSnapshot`, `vwSplitTestExposures`), Communications V2 Additions (`CommunicationSuppressionList`, additive `CommunicationSuppression` and `CommunicationEndpoint` AI Agent Endpoint columns), Workflows Enrollment (`WorkflowEnrollment` with `CurrentTaskID`), and MJ Pages in Core (`PageDomain`, `Page`, `PageVersion`).
- 976e255: Add normalized external messaging app hosting (`MJ: Messaging Apps`, `MJ: Messaging App Agents`) and scoped channel notification routing (`MJ: Scoped Notification Targets`), plus the `Messaging` direct-message channel across user notification types, preferences, and scoped notification configs.
  - **Normalized schema:** `MessagingApp` links to `CommunicationProvider` (seeded with `Microsoft Teams` and `Slack` under the `Messaging` base message type) and stores encrypted secrets in `Credential`. `MessagingAppAgent` maps N:M agent assignments for `Assigned Agents` apps. `ScopedNotificationTarget` routes notification types and scoped entity records (such as failed scheduled job runs) to external chat channels without adding platform-specific columns to `ScheduledJob`.
  - **Unified runtime & notifications:** `NotificationEngine` loads `MJ: Scoped Notification Targets` and dispatches both personal DMs and scoped channel alerts through a unified `MessagingNotificationSender` for Teams and Slack. `ScheduledJobEngine` and `NotificationManager` pass job scope and run status to `NotificationEngine`.
  - **4 Remote Operations:** `MessagingApps.GetStatus`, `MessagingApps.VerifyCredentials`, `MessagingApps.Save`, and `MessagingApps.BuildManifest`. Deleting an app uses standard entity `Delete()` with cascade cleanup of child assignments, targets, and unreferenced credentials.
  - **Explorer UI & CLI:** `@memberjunction/ng-messaging-apps` powers the Agent Relay Microsoft Teams and Slack pages and the AI Agent publish buttons. `mj teams manifest` builds Teams app packages from `MJ: Messaging Apps` records.

- f0507b7: Add persistent public/DM/reply/file meeting chat (`MeetingChatMessage` with strict DB DM row-level security and `Meeting.ChatPolicy`), chronological FIFO raise-hand queues (`mj.handRaised`), floating emoji burst reactions (`mj.reaction`), opt-in server `BaseSpeechToText` live captions (`lk.transcription`) persisted to `MJ: Transcripts` and a WebVTT sidecar (`Meeting.TranscriptID`, `Meeting.CaptionsFileID`), and chunk-free `mj.whiteboard` Text Streams with late-joiner sync (`mj.whiteboard.syncReq`) and Save to MJ Artifact persistence.
- 303c70b: Add instant Meet Now rooms, unauthenticated standalone `/meet/:code` and Magic Link external guest routes backed by `GuestMeetingResolver` with fail-closed pre-JWT Waiting Room admission, dual-key passcode rate limiting, Host/Co-Host moderation controls, blocking Recording Consent modal and chime, and native SQL Server + PostgreSQL Row-Level Security filters across Meeting, MeetingParticipant, and MeetingWaitingRoomEntry.
- 94409e7: Add native `MJMeetProvider` and `MJMeetTranscriptSource` (`RequiresProviderCredentials = false`), seed `MJMeet` provider metadata and `MEETING_PROVIDER_IDS.MJ_MEET`, and ship the layered L0/L1/L2 MJ Meet scheduling, RFC-5545 `.ics`, dial-in (`tel:+1...,,PIN#`), embed card, quick-meet, and `BaseDashboardPart` dashboard widgets (`MeetQuickLaunchWidget`, `MeetUpcomingMeetingsWidget`).
- 7335284: Add MJ Meet Slice 9 (P4-A, P4-B, P4-C): multi-segment cloud recording (`__mj.MeetingRecordingSegment` across SQL Server and PostgreSQL with Native RLS), Pause/Resume and `AudioOnly` LiveKit egress with E2EE refusal (`E2EE_RECORDING_UNSUPPORTED`), storage account config check, idempotent `egress_ended` segment registration, synchronized `<mj-meeting-replay>` post-meeting replay workspace (multi-segment playlist, clickable transcript seek, WebVTT captions, Chat Archive, Saved Whiteboards), and unified **Meet Home** hub with nav disambiguation, zero-compile-dep runtime BizApps Meetings merge/deduplication, and mobile `< 768px` 44px touch targets.
- 3f9dda5: Notifications have a new Messaging channel: a direct message from a connected chat app, such as Microsoft Teams or Slack. It works like the in-app, email and SMS channels. New columns: `DefaultMessaging` on `MJ: User Notification Types` (default off), `MessagingEnabled` on `MJ: User Notification Preferences`, and `Messaging` (Allow or Deny) on `MJ: Scoped Notification Configs`. A chat app registers with `NotificationEngine.Instance.RegisterMessagingSender`; the engine sends to each registered chat app without waiting, and `NotificationResult.messagingSent` tells whether one got the notification. A scheduled job sends a chat app direct message only when it sends in-app notifications. The notification settings in MJ Explorer have a Chat Apps checkbox for each type, shown when `MessagingAppEngine` has at least one active messaging app. The seeded scoped config that silences grants written by the system user now also denies the Messaging channel. The PostgreSQL migration is made at release time.
- bcdf4ca: Add the `MJ: Page Widget Types` (`PageWidgetType`) registry entity (SQL Server + PostgreSQL migrations), declarative external widget registration, same-origin island `frame-src` CSP support, and island conversion beacon helpers in `@memberjunction/public-pages-core`, provider-scoped TTL-cached DB hydration across `PagesDataAccess`, `PagesEdgeRouter`, and MJ Pages actions in `@memberjunction/server`, and `BasePageWidgetConfigComponent` dynamic inspector + palette/preview/direct-publish wiring in `@memberjunction/ng-pages` and Web Studio (`PagesResourceComponent`).

### Patch Changes

- eaa1a53: MJ Meet polish: restore model, voice, and persona/avatar selection on Meet Home and the in-room AI Agents panel (honoring `REALTIME_ADVANCED_SESSION_CONTROLS` and per-agent `realtime.allowUserModelOverride` / default model); hydrate active room agent rosters (`GetLiveKitRoomAgents`), surface removal errors cleanly, and replace "Remove & Ban" with "Remove Agent" on AI participants; switch default multi-agent turn-taking to model-native live roster awareness (preserving `MJ_REALTIME_MODERATOR_MODE=on`); fix chat message duplication via server-ID reconciliation, project the stage action strip cleanly above the footer control bar without overlapping chat or video nameplates, polish Green Room pre-join layout and device defaults, enable Whiteboard and Pinning in Meet, and refresh `ServerBootstrap` class registrations.
- 77e695f: Core MJ Pages. The new zero-dependency `@memberjunction/public-pages-core` holds the typed page-spec AST, `ValidatePageSpec` / `SanitizePageSpec` (XSS-safe rich text, URL, CSS-token and JSON-LD handling), an extensible `BlockRegistry` with 12 core blocks and plugin/alias support, `CompileBrandKitCssVariables` with a WCAG contrast audit and automatic on-colors, and a nonce-protected SSR renderer with lazy web-component islands and a strict CSP builder. `@memberjunction/ng-public-host` now reuses its path, slug and URL helpers. MJServer mounts `PagesEdgeRouter` at `ApiRoute('/pages')` (custom domains, safe redirects and headers, `PublicEdgeGuard`, split-test assignment before render, pinned BrandKit styling, consent-aware `Page View` engagement events, a client beacon) and adds the `Pages: Create Page From Brief`, `Pages: Clone Page As Split Variant`, `Pages: Publish Page` and `Pages: Get Page Metrics` actions. The new `@memberjunction/ng-pages` widgets (`<mj-pages-workspace>`, `<mj-page-block-editor>`, `<mj-page-domains-panel>`) power the `PagesResource` Explorer dashboard. Server and Angular bootstrap manifests register the new classes, and Explorer core lazy-loads the Pages dashboard module.
- 4a4aa72: Add unified first-party anonymous visitor identity (`CoreVisitorService`) with SHA-256 `VisitorKeyHash`, isolated 3P `EnrichmentProfile`, jurisdiction-aware consent, attribution-preserving `MergeVisitorIdentity`, GDPR `ForgetVisitor`, and unified `realtimeWidget/visitorIdentity.ts` delegation; add buffered `EngagementEventService` (`engagement.ingest` WorkQueue handler), `BotEventClassifier`, retroactive attribution helpers, and the `PublicEdgeGuard`-protected `ApiRoute('/engagement')` beacon router.
- Updated dependencies [12e668d]
- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [fb4c0ed]
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [b7c2a8a]
- Updated dependencies [b93aba7]
- Updated dependencies [0c8f1ac]
- Updated dependencies [e028032]
- Updated dependencies [d953084]
- Updated dependencies [9455f9c]
- Updated dependencies [8a0ffcb]
- Updated dependencies [57a3e8c]
- Updated dependencies [8ba47da]
- Updated dependencies [0563a5e]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [57a3e8c]
- Updated dependencies [57a3e8c]
- Updated dependencies [9db0caf]
- Updated dependencies [57a3e8c]
- Updated dependencies [c2ba730]
- Updated dependencies [d8116b5]
- Updated dependencies [5f53d0e]
- Updated dependencies [434a681]
- Updated dependencies [976e255]
- Updated dependencies [12f6997]
- Updated dependencies [a85e693]
- Updated dependencies [7271698]
- Updated dependencies [4763f00]
- Updated dependencies [f0507b7]
- Updated dependencies [303c70b]
- Updated dependencies [94409e7]
- Updated dependencies [7335284]
- Updated dependencies [eaa1a53]
- Updated dependencies [950a469]
- Updated dependencies [3f9dda5]
- Updated dependencies [be6d288]
- Updated dependencies [bcdf4ca]
- Updated dependencies [77e695f]
- Updated dependencies [2e247ea]
- Updated dependencies [57a3e8c]
- Updated dependencies [efc5416]
- Updated dependencies [2ce2a05]
- Updated dependencies [4b3b063]
- Updated dependencies [7764e64]
- Updated dependencies [910f3e1]
- Updated dependencies [b7aacb7]
- Updated dependencies [e055a4f]
- Updated dependencies [77c7987]
- Updated dependencies [83a7e6a]
- Updated dependencies [0c72686]
- Updated dependencies [5305047]
- Updated dependencies [516f94f]
- Updated dependencies [ed500cf]
- Updated dependencies [a51b5a0]
- Updated dependencies [4db71e8]
- Updated dependencies [1684a4b]
- Updated dependencies [0b1c871]
- Updated dependencies [bc896a4]
- Updated dependencies [cb8024b]
- Updated dependencies [4a4aa72]
- Updated dependencies [daf4f82]
- Updated dependencies [1d34911]
- Updated dependencies [b1f263f]
- Updated dependencies [eae3313]
  - @memberjunction/server@6.3.0-edge.6
  - @memberjunction/core@6.3.0-edge.6
  - @memberjunction/core-entities@6.3.0-edge.6
  - @memberjunction/generic-database-provider@6.3.0-edge.6
  - @memberjunction/ai-cli-harnesses@6.3.0-edge.6
  - @memberjunction/ai-engine-base@6.3.0-edge.6
  - @memberjunction/ai-prompts@6.3.0-edge.6
  - @memberjunction/ai-provider-bundle@6.3.0-edge.6
  - @memberjunction/core-entities-server@6.3.0-edge.6
  - @memberjunction/communication-engine@6.3.0-edge.6
  - @memberjunction/ai-core-plus@6.3.0-edge.6
  - @memberjunction/ai-agents@6.3.0-edge.6
  - @memberjunction/content-pipeline@6.3.0-edge.6
  - @memberjunction/ai-vectors-memory@6.3.0-edge.6
  - @memberjunction/clustering-engine@6.3.0-edge.6
  - @memberjunction/core-actions@6.3.0-edge.6
  - @memberjunction/communication-types@6.3.0-edge.6
  - @memberjunction/integration-engine@6.3.0-edge.6
  - @memberjunction/health@6.3.0-edge.6
  - @memberjunction/scheduling-engine@6.3.0-edge.6
  - @memberjunction/ai-betty@6.3.0-edge.6
  - @memberjunction/ai-betty-bot@6.3.0-edge.6
  - @memberjunction/ai-segmentation@6.3.0-edge.6
  - @memberjunction/ai-gemini@6.3.0-edge.6
  - @memberjunction/ai-openai@6.3.0-edge.6
  - @memberjunction/ai-bridge-server@6.3.0-edge.6
  - @memberjunction/ai-bridge-livekit@6.3.0-edge.6
  - @memberjunction/messaging-adapters@6.3.0-edge.6
  - @memberjunction/meeting-providers@6.3.0-edge.6
  - @memberjunction/codegen-lib@6.3.0-edge.6
  - @memberjunction/ai-bridge-teams@6.3.0-edge.6
  - @memberjunction/ai-assemblyai@6.3.0-edge.6
  - @memberjunction/ai-inworld@6.3.0-edge.6
  - @memberjunction/testing-engine@6.3.0-edge.6
  - @memberjunction/doc-utils@6.3.0-edge.6
  - @memberjunction/queue@6.3.0-edge.6
  - @memberjunction/ai-elevenlabs@6.3.0-edge.6
  - @memberjunction/ai-xai@6.3.0-edge.6
  - @memberjunction/server-extensions-core@6.3.0-edge.6
  - @memberjunction/task-graph@6.3.0-edge.6
  - @memberjunction/split-tests@6.3.0-edge.6
  - @memberjunction/diagnostics-server@6.3.0-edge.6
  - @memberjunction/ai-agent-harness@6.3.0-edge.6
  - @memberjunction/ai-agent-manager@6.3.0-edge.6
  - @memberjunction/database-designer-actions@6.3.0-edge.6
  - @memberjunction/database-designer-core@6.3.0-edge.6
  - @memberjunction/ai-form-builder@6.3.0-edge.6
  - @memberjunction/feature-pipelines@6.3.0-edge.6
  - @memberjunction/feature-pipelines-engine@6.3.0-edge.6
  - @memberjunction/tag-engine-base@6.3.0-edge.6
  - @memberjunction/computer-use-engine@6.3.0-edge.6
  - @memberjunction/predictive-studio@6.3.0-edge.6
  - @memberjunction/ai-recommendations-rex@6.3.0-edge.6
  - @memberjunction/ai-bridge-ringcentral@6.3.0-edge.6
  - @memberjunction/ai-bridge-twilio@6.3.0-edge.6
  - @memberjunction/ai-bridge-vonage@6.3.0-edge.6
  - @memberjunction/remote-browser-selfhost@6.3.0-edge.6
  - @memberjunction/remote-browser-server@6.3.0-edge.6
  - @memberjunction/ai-reranker@6.3.0-edge.6
  - @memberjunction/ai-vector-dupe@6.3.0-edge.6
  - @memberjunction/ai-vectors-memory-server@6.3.0-edge.6
  - @memberjunction/ai-vectors-pinecone@6.3.0-edge.6
  - @memberjunction/ai-vectors-qdrant@6.3.0-edge.6
  - @memberjunction/ai-vectors-sqlserver@6.3.0-edge.6
  - @memberjunction/ai-vectors-pgvector@6.3.0-edge.6
  - @memberjunction/video-studio@6.3.0-edge.6
  - @memberjunction/actions-apollo@6.3.0-edge.6
  - @memberjunction/actions-base@6.3.0-edge.6
  - @memberjunction/actions-bizapps-accounting@6.3.0-edge.6
  - @memberjunction/actions-bizapps-crm@6.3.0-edge.6
  - @memberjunction/actions-bizapps-formbuilders@6.3.0-edge.6
  - @memberjunction/actions-bizapps-lms@6.3.0-edge.6
  - @memberjunction/actions-bizapps-social@6.3.0-edge.6
  - @memberjunction/actions-content-autotag@6.3.0-edge.6
  - @memberjunction/actions@6.3.0-edge.6
  - @memberjunction/actions-peopledatalabs@6.3.0-edge.6
  - @memberjunction/action-runtime-host@6.3.0-edge.6
  - @memberjunction/archiving-action@6.3.0-edge.6
  - @memberjunction/archiving-engine@6.3.0-edge.6
  - @memberjunction/auth-providers@6.3.0-edge.6
  - @memberjunction/entity-communications-base@6.3.0-edge.6
  - @memberjunction/communication-ms-graph@6.3.0-edge.6
  - @memberjunction/communication-sendgrid@6.3.0-edge.6
  - @memberjunction/content-autotagging@6.3.0-edge.6
  - @memberjunction/encryption@6.3.0-edge.6
  - @memberjunction/external-data-sources@6.3.0-edge.6
  - @memberjunction/external-data-source-databricks@6.3.0-edge.6
  - @memberjunction/external-data-source-mongodb@6.3.0-edge.6
  - @memberjunction/external-data-source-mysql@6.3.0-edge.6
  - @memberjunction/external-data-source-oracle@6.3.0-edge.6
  - @memberjunction/external-data-source-postgres@6.3.0-edge.6
  - @memberjunction/external-data-source-sqlserver@6.3.0-edge.6
  - @memberjunction/external-data-source-snowflake@6.3.0-edge.6
  - @memberjunction/integration-actions@6.3.0-edge.6
  - @memberjunction/data-context-server@6.3.0-edge.6
  - @memberjunction/storage@6.3.0-edge.6
  - @memberjunction/excel-addin-server@6.3.0-edge.6
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.6
  - @memberjunction/react-linter@6.3.0-edge.6
  - @memberjunction/record-cloning-base@6.3.0-edge.6
  - @memberjunction/record-cloning@6.3.0-edge.6
  - @memberjunction/record-comparison@6.3.0-edge.6
  - @memberjunction/record-set-processor@6.3.0-edge.6
  - @memberjunction/rubrics-base@6.3.0-edge.6
  - @memberjunction/rubrics@6.3.0-edge.6
  - @memberjunction/scheduling-actions@6.3.0-edge.6
  - @memberjunction/scheduling-engine-base@6.3.0-edge.6
  - @memberjunction/search-engine@6.3.0-edge.6
  - @memberjunction/templates@6.3.0-edge.6
  - @memberjunction/testing-integration@6.3.0-edge.6
  - @memberjunction/web-search-engine@6.3.0-edge.6
  - @memberjunction/work-queue-engine@6.3.0-edge.6
  - @memberjunction/work-queue-samples@6.3.0-edge.6
  - @memberjunction/work-queue-server@6.3.0-edge.6
  - @memberjunction/esignature@6.3.0-edge.6
  - @memberjunction/geo-core@6.3.0-edge.6
  - @memberjunction/ai-anthropic@6.3.0-edge.6
  - @memberjunction/ai-azure@6.3.0-edge.6
  - @memberjunction/ai-bedrock@6.3.0-edge.6
  - @memberjunction/ai-blackforestlabs@6.3.0-edge.6
  - @memberjunction/ai-cerebras@6.3.0-edge.6
  - @memberjunction/ai-cloudflare@6.3.0-edge.6
  - @memberjunction/ai-cohere@6.3.0-edge.6
  - @memberjunction/ai-deepinfra@6.3.0-edge.6
  - @memberjunction/ai-fireworks@6.3.0-edge.6
  - @memberjunction/ai-groq@6.3.0-edge.6
  - @memberjunction/ai-heygen@6.3.0-edge.6
  - @memberjunction/ai-huggingface@6.3.0-edge.6
  - @memberjunction/ai-inception@6.3.0-edge.6
  - @memberjunction/ai-lmstudio@6.3.0-edge.6
  - @memberjunction/ai-llamacpp@6.3.0-edge.6
  - @memberjunction/ai-local-embeddings@6.3.0-edge.6
  - @memberjunction/ai-minimax@6.3.0-edge.6
  - @memberjunction/ai-mistral@6.3.0-edge.6
  - @memberjunction/ai-ollama@6.3.0-edge.6
  - @memberjunction/ai-openrouter@6.3.0-edge.6
  - @memberjunction/ai-siliconflow@6.3.0-edge.6
  - @memberjunction/ai-systemone@6.3.0-edge.6
  - @memberjunction/ai-vertex@6.3.0-edge.6
  - @memberjunction/ai-zhipu@6.3.0-edge.6
  - @memberjunction/diagnostics@6.3.0-edge.6
  - @memberjunction/esignature-docusign@6.3.0-edge.6
  - @memberjunction/esignature-dropboxsign@6.3.0-edge.6
  - @memberjunction/esignature-pandadoc@6.3.0-edge.6
  - @memberjunction/dynamic-packages@6.3.0-edge.6

## 6.3.0-edge.5

### Minor Changes

- 7bb2acf: Implement MemberJunction framework-side Content Pipeline and Work Queue substrate fixes:
  - **RecordSetProcessor & Work Queue bridge (`S0`–`S2`, `S4`–`S6`, `N4`):** Enforce `MaxRecords` before calling `IRecordSetSource.NextBatch`, forward per-record `Signal`/`Attempt`/`MaxAttempts`/`DeliveryID`/`ReportProgress` and `IRecordSetSource.Close()`, refuse `DryRun` on queue-backed runs, settle per-record lease aborts immediately without tripping the run circuit breaker, add an open scope registry seam on `RecordProcessorRegistry` and `RecordProcessExecutor` (with `MaxRecords` on `RunRecordProcessOptions`), and implement `QueueRecordSetSource`, `QueueAwareProcessRunTracker`, and module-load `RegisterQueueScope()` in `@memberjunction/work-queue-engine`.
  - **Multimodal duration caps, streaming clip slicing, and model-aware fallback (`W1`):** Add `MaxVideoDurationSeconds` / `MaxAudioDurationSeconds` to `FileCapabilities` and optional `modelName` support on `BaseEmbeddings.GetFileCapabilities(modelName?)` (`GeminiEmbedding`: 120s / 80s for `gemini-embedding-2*`, text-only `null` for `gemini-embedding-001` / `text-embedding-004`); add bounded `ContentMediaLoader.DownloadFileToTempFile()` and pluggable `BaseMediaClipProcessor` / `FfmpegMediaClipProcessor` (with container/MIME transcode fallback and duration overshoot verification); probe and window textless audio/video via `FixedWindowSegmenter` (and clamp `TranscriptSegmenter` `MaxChapterMs`) in `SegmentStage`; slice `[StartMs, EndMs]` clips from a single per-`Finalize` temp file with inline byte clamping and capability-gated text fallback in `EmbedStage`.
  - **Item title in embedded text (`W3`):** Include the owning item's title in `protected EmbedStage.FormatEmbedText()`, deduplicated on whole-phrase boundaries against `Decorator` and `SegmentTitle`.
  - **Additional extractors & content file type metadata (`N5`):** Add OOXML `.pptx` (with `<p:sldIdLst>` slide ordering, `.rels` notes mapping, and pre-inflate entry filtering) and hardened legacy OLE2 `.doc` / `.ppt` support in `@memberjunction/document-parsing`; extend `WordExtractor` (`docx`, `doc`), register `PresentationExtractor` (`pptx`, `ppt`) and `XmlExtractor` (`xml` — namespace-aware JATS, NISO BITS, and generic XML fallback with `protected` extension points); wire `XML` (`Xml`), `DOC` (`Word`), `PPT` (`Presentation`), and `PPTX` (`Presentation`) in `metadata/content-file-types/.content-file-types.json`; and update `@memberjunction/server-bootstrap`'s class registration manifest.
  - **Pipeline stage & committer fixes (`#9`, `#10`, `#11`):** Promote `DiscoverStage.ResolveWalkSource` to `protected`, guard all persistence calls against aborted per-record leases, persist children and sweep orphans in `PipelineProcessor.finalizeBatch()`, thread per-record queue context through unique-`RecordID` batch waves in `ProcessBatch` and `finalizeBatch`, propagate `FailureKind` and final-attempt `Failed` commits in `PipelineProcessor`, preserve `DeliveryID` in `PipelineProcessRunTracker`, and set downstream statuses to `Pending` on first extraction in `WorkingRecordCommitter` only when all downstream statuses are null or `'Pending'`.

- 8bd7a1d: Deliver the platform-wide User Views, Data Explorer, cross-stack viewing, and Explorer consolidation capabilities (with zero SQL migrations and declarative `metadata/` additions for view types, viewing components, User Views actions, Query Builder agent integration, and consolidated Explorer applications):
  - Extract the framework-agnostic L0 `@memberjunction/viewing-core` runtime (`ViewerQueryPlanner`, `FilterPillAdapter`, `GridEditSessionCore`, `WorkspaceDraftState`, `DataExplorerLayoutPrefsV1`, `ViewTypeRegistryCore`, `KanbanGroupingEngine`, `PivotAggregatorEngine`, `ChartSeriesEngine`, `CalendarPlacement`, and field/column/card formatters).
  - Upgrade `<mj-view-workspace>`, `DataExplorerDashboardComponent`, `UserViewResource`, and `<mj-entity-data-grid>` with `<mj-split-pane>`, `UserInfoEngine` preference persistence, FLS/RLS/concurrency-gated inline editing, FK lookup editor, context menus, `TransactionGroup` bulk edits, visual filter pills, `<mj-ai-filter-bar>` + `SmartFilterPreviewResolver` (`PreviewSmartFilter`), Alternate Base View selector, and the zero-cycle tabbed `RichRecordInspectorDrawerComponent`.
  - Add pluggable Kanban, Chart, and Pivot view types, `<mj-view-sharing-panel>` (`MJ: Resource Permissions` + `IsShared` sync), User View Categories, Pin to Home, Add to Dashboard, and columnar/keyset (`AfterKey`) query planning.
  - Support pure-TS utility parts (`language: "ts"`, `type: "utility"`), host `utilities.views` + `callbacks.OpenUserView` with default-deny `dataRequirements.views` allowlist and host FLS scrubbing, reusable viewing TSX/TS `ComponentSpec`s (`UserViewViewer`, `EntityDataGrid`, `FilterPillBar`, `KanbanBoard`, `PivotMatrix`, `RecordCardGrid`, `ViewingQueryHelpers`, `ViewingFilterHelpers`), Query Builder `Create User View` / `Update User View` / `List User Views` actions, and consolidated Explorer application routing (`MOVED_NAV_ITEMS`).

- b2d3c8e: Only an Owner may now create, change or delete the records that define access: Entity Permissions, Entity Field Permissions, Row Level Security Filters, Authorizations, Authorization Roles, Action Authorizations and Application Roles, plus an entity's EnableFieldLevelSecurity flag. On a stock install the Developer (and for most of these, Integration) role could write all of them, so a non-Owner holding Developer could grant a role they hold access they were never given. The rule is enforced in the server entity classes, so it covers every entity-object write path and cannot be skipped with ReplayOnly; metadata sync, CodeGen, runtime schema updates, Open App installs and magic-link provisioning run as the system user and are unaffected. Cloning an Application (which copies its Application Roles) or an Action (which copies its Action Authorizations) now requires an Owner, as cloning a Role already did.

  MJ: Users gains two rules: no save or delete may leave the platform without an active Owner other than the system user (Owners included), and a non-Owner may no longer change the EmployeeID / LinkedRecordType / LinkedEntityID / LinkedEntityRecordID links on their own record, which row-level security filters can scope through. Upgrade note: deployments where people who are not Owners manage permissions, apps or authorizations need to make those people Owners.

- c61bb75: Add `Create User View`, `Update User View`, and `List User Views` actions in `@memberjunction/core-actions` with caller `ContextUser` and `MJ: User Views` RLS enforcement, owner-only `CustomWhereClause` gating, field-level security (`GetDeniedReadFields`) scrubbing/blocking across columns/filter/sort/display state, mandatory dry-run `RunView` validation prior to save, read-only agent policy ceiling handling with `DraftViewSpec` emission, Data Explorer deep-link/`OpenResourceCommand` outputs, and declarative action, Query Builder agent, and prompt decision-matrix metadata.
- 8894a30: World-class User Views v2 across all 10 built-in ViewTypes, unified L0/L1 Kanban, Next-Gen Pivot & Chart Studio, Universal Live/Frozen Embeds in MJ Docs/Sheets/Slides, strongly-typed Agent Actions, Just Ask multi-view intelligence, and general-purpose ComponentSpec API documentation:
  - **L0 `@memberjunction/viewing-core`**: Added strongly-typed `ViewDisplayState` config contracts (`*ViewConfigSpec`), `VIEW_TYPE_CONFIG_SCHEMAS`, `ValidateTypedViewConfig()`, `EmbedContractSpec`, Kanban swimlanes/summaries/optimistic move state machine, Pivot multi-level hierarchies/subtotals/`% of Row|Col|Total`/heatmap bounds/matrix export, Chart dual-axis Combo Bar+Line + Scatter OLS trendlines, Calendar continuous multi-day span-bar lane packing & Agenda mode, Timeline Gantt engine, Grid conditional formatting & footer summaries, TagCloud aggregator, Cluster 2D convex hull & k-NN geometry, and Map spatial lasso utilities.
  - **Unified Kanban (`@memberjunction/ng-kanban` + `KanbanViewRenderer`)**: Upgraded `<mj-kanban-board>` with `ng-template` slots, calm-surface stage dots, WIP limits, column summaries, 44px collapsed rails, horizontal collapsible swimlanes, hover multi-select + Shift+click range, keyboard moves, inline quick-add, and cancelable `BeforeCardMove`/`AfterCardMove` (paired with `bizapps-tasks` migration).
  - **Next-Gen Pivot & Chart Studio (`@memberjunction/ng-charts` + `ng-entity-viewer`)**: Added L1 `<mj-combo-chart>` and `<mj-scatter-chart>`, 9-type visual Chart Gallery, floating Studio popover, interactive legend series toggling, PNG/SVG export, Pivot multi-level collapsible hierarchies, Heatmap/Data Bars, Excel/CSV matrix export, collapsible Field Wells drawer, and compact Home Dashboard card mode.
  - **Universal Live & Frozen Embeds (`DocumentLiveBlockEngine` + `@memberjunction/ng-artifacts`)**: Built `<mj-artifact-embed-frame>` and `<mj-universal-embed-picker>` wired into MJ Docs (`/embed` + live blocks), MJ Sheets (floating widgets + Saved View live tables), and MJ Slides (16:9 canvas + auto-freeze in Presentation Mode) with HMAC-signed `ViewTypeID + DisplayState` snapshots, viewer-scoped FLS scrubbing, and cycle protection.
  - **All 7 Remaining ViewTypes (10/10 Registry Coverage) & Unified Gantt**: Registered new `TagCloudViewType` (`<mj-word-cloud>` + drill-down), enabled `Cards` configuration (`SupportsConfiguration: 1`, Magazine/Masonry/Compact + field-role mapping), upgraded Map (floating mode bar, spatial lasso drill-down, geocoding health), Grid (sticky totals footer, conditional formatting, inline quick-add, column pinning, TSV copy), Timeline (unified onto `@memberjunction/ng-gantt` `<mj-gantt-chart>` shared with `bizapps-tasks`, DST-safe drag reschedule, `cursor: pointer`), Calendar (Agenda mode, multi-day spanning bars, `+N more` popover, mini-month, DST-safe drag), and Cluster (convex hulls, semantic labels, 2-sigma outliers, Save Cluster as List).
  - **Metadata-Driven `MJ: View Types.Configuration` Studio & Overview Previews**: Added `ViewType.Configuration` (`NVARCHAR(MAX) NULL`, `JSONType: ViewTypeConfiguration`, SQL Server + PostgreSQL migrations), upgraded `<mj-view-config-panel>` to support unified metadata-driven tab lists, per-tab pluggable `DriverClass` components, full custom prop-sheet takeover (`PropertySheetMode: 'custom'`), non-destructive ViewType switching, and `RequiresVisibleColumns` validation, and replaced hardcoded Data Explorer Overview card motifs with metadata-driven tokenized SVGs sanitized via strict allowlist `SanitizePreviewSvg`.
  - **Actions, Just Ask, Query Builder & Docs**: Added `ViewTypeConfigJson` validation to `Create/Update User View`, added `Get View Type Schema` action, extended `PreviewSmartFilter` Just Ask + Query Builder prompts across all 10 ViewTypes, and published `guides/VIEWING_COMPONENTS_API_GUIDE.md` + updated `guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md`.

### Patch Changes

- 182a0a0: Regenerate the two server class-registration manifests. The class list is unchanged: 16 entries in each file move to the chunk the generator puts them in, after a text merge left one chunk four entries too long. This clears the manifest freshness gate, which has failed every full build on `next` since #7331 merged.
- Updated dependencies [d1ee189]
- Updated dependencies [0d6674c]
- Updated dependencies [fb118b7]
- Updated dependencies [cdbe74b]
- Updated dependencies [eab6c5c]
- Updated dependencies [7bb2acf]
- Updated dependencies [fda9063]
- Updated dependencies [c3d8b49]
- Updated dependencies [c3d8b49]
- Updated dependencies [8d98e72]
- Updated dependencies [a5ca48e]
- Updated dependencies [8bd7a1d]
- Updated dependencies [0dff249]
- Updated dependencies [055ec6c]
- Updated dependencies [e72222d]
- Updated dependencies [47d7adf]
- Updated dependencies [1084584]
- Updated dependencies [8032d59]
- Updated dependencies [d0917fe]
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
- Updated dependencies [95a8dfe]
- Updated dependencies [e8ca954]
- Updated dependencies [abc42f2]
- Updated dependencies [83d9aea]
- Updated dependencies [d445f8c]
- Updated dependencies [7ba0ca6]
- Updated dependencies [c72a3e3]
- Updated dependencies [8ac2001]
- Updated dependencies [3d22d7c]
- Updated dependencies [3efcd0c]
- Updated dependencies [a49f966]
- Updated dependencies [5623123]
- Updated dependencies [3889157]
- Updated dependencies [ed2e38b]
- Updated dependencies [0d6674c]
- Updated dependencies [69ab07b]
- Updated dependencies [9fd8f6e]
- Updated dependencies [529da2b]
- Updated dependencies [57852d7]
- Updated dependencies [20fe755]
- Updated dependencies [57852d7]
- Updated dependencies [8894a30]
  - @memberjunction/core@6.3.0-edge.5
  - @memberjunction/integration-engine@6.3.0-edge.5
  - @memberjunction/archiving-engine@6.3.0-edge.5
  - @memberjunction/content-pipeline@6.3.0-edge.5
  - @memberjunction/server@6.3.0-edge.5
  - @memberjunction/generic-database-provider@6.3.0-edge.5
  - @memberjunction/communication-types@6.3.0-edge.5
  - @memberjunction/communication-engine@6.3.0-edge.5
  - @memberjunction/communication-sendgrid@6.3.0-edge.5
  - @memberjunction/core-entities@6.3.0-edge.5
  - @memberjunction/entity-communications-base@6.3.0-edge.5
  - @memberjunction/core-actions@6.3.0-edge.5
  - @memberjunction/ai-gemini@6.3.0-edge.5
  - @memberjunction/record-set-processor@6.3.0-edge.5
  - @memberjunction/work-queue-engine@6.3.0-edge.5
  - @memberjunction/core-entities-server@6.3.0-edge.5
  - @memberjunction/react-linter@6.3.0-edge.5
  - @memberjunction/ai-agent-harness@6.3.0-edge.5
  - @memberjunction/ai-agents@6.3.0-edge.5
  - @memberjunction/actions-base@6.3.0-edge.5
  - @memberjunction/encryption@6.3.0-edge.5
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.5
  - @memberjunction/codegen-lib@6.3.0-edge.5
  - @memberjunction/storage@6.3.0-edge.5
  - @memberjunction/ai-core-plus@6.3.0-edge.5
  - @memberjunction/ai-prompts@6.3.0-edge.5
  - @memberjunction/computer-use-engine@6.3.0-edge.5
  - @memberjunction/messaging-adapters@6.3.0-edge.5
  - @memberjunction/scheduling-actions@6.3.0-edge.5
  - @memberjunction/content-autotagging@6.3.0-edge.5
  - @memberjunction/predictive-studio@6.3.0-edge.5
  - @memberjunction/ai-assemblyai@6.3.0-edge.5
  - @memberjunction/doc-utils@6.3.0-edge.5
  - @memberjunction/actions@6.3.0-edge.5
  - @memberjunction/task-graph@6.3.0-edge.5
  - @memberjunction/templates@6.3.0-edge.5
  - @memberjunction/record-comparison@6.3.0-edge.5
  - @memberjunction/record-cloning@6.3.0-edge.5
  - @memberjunction/ai-agent-manager@6.3.0-edge.5
  - @memberjunction/scheduling-engine@6.3.0-edge.5
  - @memberjunction/ai-engine-base@6.3.0-edge.5
  - @memberjunction/database-designer-actions@6.3.0-edge.5
  - @memberjunction/database-designer-core@6.3.0-edge.5
  - @memberjunction/ai-form-builder@6.3.0-edge.5
  - @memberjunction/feature-pipelines@6.3.0-edge.5
  - @memberjunction/feature-pipelines-engine@6.3.0-edge.5
  - @memberjunction/tag-engine-base@6.3.0-edge.5
  - @memberjunction/ai-recommendations-rex@6.3.0-edge.5
  - @memberjunction/ai-bridge-livekit@6.3.0-edge.5
  - @memberjunction/ai-bridge-ringcentral@6.3.0-edge.5
  - @memberjunction/ai-bridge-teams@6.3.0-edge.5
  - @memberjunction/ai-bridge-twilio@6.3.0-edge.5
  - @memberjunction/ai-bridge-vonage@6.3.0-edge.5
  - @memberjunction/ai-bridge-server@6.3.0-edge.5
  - @memberjunction/remote-browser-selfhost@6.3.0-edge.5
  - @memberjunction/remote-browser-server@6.3.0-edge.5
  - @memberjunction/ai-reranker@6.3.0-edge.5
  - @memberjunction/ai-segmentation@6.3.0-edge.5
  - @memberjunction/ai-vector-dupe@6.3.0-edge.5
  - @memberjunction/ai-vectors-memory@6.3.0-edge.5
  - @memberjunction/ai-vectors-memory-server@6.3.0-edge.5
  - @memberjunction/ai-vectors-pinecone@6.3.0-edge.5
  - @memberjunction/ai-vectors-qdrant@6.3.0-edge.5
  - @memberjunction/ai-vectors-sqlserver@6.3.0-edge.5
  - @memberjunction/ai-vectors-pgvector@6.3.0-edge.5
  - @memberjunction/video-studio@6.3.0-edge.5
  - @memberjunction/actions-apollo@6.3.0-edge.5
  - @memberjunction/actions-bizapps-accounting@6.3.0-edge.5
  - @memberjunction/actions-bizapps-crm@6.3.0-edge.5
  - @memberjunction/actions-bizapps-formbuilders@6.3.0-edge.5
  - @memberjunction/actions-bizapps-lms@6.3.0-edge.5
  - @memberjunction/actions-bizapps-social@6.3.0-edge.5
  - @memberjunction/actions-content-autotag@6.3.0-edge.5
  - @memberjunction/actions-peopledatalabs@6.3.0-edge.5
  - @memberjunction/action-runtime-host@6.3.0-edge.5
  - @memberjunction/archiving-action@6.3.0-edge.5
  - @memberjunction/auth-providers@6.3.0-edge.5
  - @memberjunction/communication-ms-graph@6.3.0-edge.5
  - @memberjunction/diagnostics-server@6.3.0-edge.5
  - @memberjunction/external-data-sources@6.3.0-edge.5
  - @memberjunction/external-data-source-databricks@6.3.0-edge.5
  - @memberjunction/external-data-source-mongodb@6.3.0-edge.5
  - @memberjunction/external-data-source-mysql@6.3.0-edge.5
  - @memberjunction/external-data-source-oracle@6.3.0-edge.5
  - @memberjunction/external-data-source-postgres@6.3.0-edge.5
  - @memberjunction/external-data-source-sqlserver@6.3.0-edge.5
  - @memberjunction/external-data-source-snowflake@6.3.0-edge.5
  - @memberjunction/health@6.3.0-edge.5
  - @memberjunction/integration-actions@6.3.0-edge.5
  - @memberjunction/data-context-server@6.3.0-edge.5
  - @memberjunction/queue@6.3.0-edge.5
  - @memberjunction/meeting-providers@6.3.0-edge.5
  - @memberjunction/excel-addin-server@6.3.0-edge.5
  - @memberjunction/record-cloning-base@6.3.0-edge.5
  - @memberjunction/rubrics-base@6.3.0-edge.5
  - @memberjunction/rubrics@6.3.0-edge.5
  - @memberjunction/scheduling-engine-base@6.3.0-edge.5
  - @memberjunction/search-engine@6.3.0-edge.5
  - @memberjunction/server-extensions-core@6.3.0-edge.5
  - @memberjunction/testing-engine@6.3.0-edge.5
  - @memberjunction/testing-integration@6.3.0-edge.5
  - @memberjunction/web-search-engine@6.3.0-edge.5
  - @memberjunction/work-queue-samples@6.3.0-edge.5
  - @memberjunction/work-queue-server@6.3.0-edge.5
  - @memberjunction/esignature@6.3.0-edge.5
  - @memberjunction/geo-core@6.3.0-edge.5
  - @memberjunction/ai-anthropic@6.3.0-edge.5
  - @memberjunction/ai-azure@6.3.0-edge.5
  - @memberjunction/ai-bedrock@6.3.0-edge.5
  - @memberjunction/ai-betty@6.3.0-edge.5
  - @memberjunction/ai-betty-bot@6.3.0-edge.5
  - @memberjunction/ai-blackforestlabs@6.3.0-edge.5
  - @memberjunction/ai-provider-bundle@6.3.0-edge.5
  - @memberjunction/ai-cerebras@6.3.0-edge.5
  - @memberjunction/ai-cloudflare@6.3.0-edge.5
  - @memberjunction/ai-cohere@6.3.0-edge.5
  - @memberjunction/ai-deepinfra@6.3.0-edge.5
  - @memberjunction/ai-elevenlabs@6.3.0-edge.5
  - @memberjunction/ai-fireworks@6.3.0-edge.5
  - @memberjunction/ai-groq@6.3.0-edge.5
  - @memberjunction/ai-heygen@6.3.0-edge.5
  - @memberjunction/ai-huggingface@6.3.0-edge.5
  - @memberjunction/ai-inception@6.3.0-edge.5
  - @memberjunction/ai-inworld@6.3.0-edge.5
  - @memberjunction/ai-lmstudio@6.3.0-edge.5
  - @memberjunction/ai-llamacpp@6.3.0-edge.5
  - @memberjunction/ai-local-embeddings@6.3.0-edge.5
  - @memberjunction/ai-minimax@6.3.0-edge.5
  - @memberjunction/ai-mistral@6.3.0-edge.5
  - @memberjunction/ai-ollama@6.3.0-edge.5
  - @memberjunction/ai-openai@6.3.0-edge.5
  - @memberjunction/ai-openrouter@6.3.0-edge.5
  - @memberjunction/ai-siliconflow@6.3.0-edge.5
  - @memberjunction/ai-systemone@6.3.0-edge.5
  - @memberjunction/ai-vertex@6.3.0-edge.5
  - @memberjunction/ai-zhipu@6.3.0-edge.5
  - @memberjunction/ai-xai@6.3.0-edge.5
  - @memberjunction/diagnostics@6.3.0-edge.5
  - @memberjunction/esignature-docusign@6.3.0-edge.5
  - @memberjunction/esignature-dropboxsign@6.3.0-edge.5
  - @memberjunction/esignature-pandadoc@6.3.0-edge.5
  - @memberjunction/dynamic-packages@6.3.0-edge.5

## 6.3.0-edge.4

### Minor Changes

- 44c3aa4: Canon Follow-Up Slice 2 (Wave 6 learning — reachable, costed, and through the prompt runner):
  - Added first-class MJ Actions (`Build Canon Concept Profiles`, `Propose Canon Usage Measures`, `Run Canon Dreaming Cycle`, `Run Canon Harness Refiner`) with active action metadata and four disabled scheduled jobs.
  - Migrated `CanonConceptProfileBuilder`, `CanonDreamingCycleService`, and `CanonHarnessRefinerService` off caller-supplied model callbacks onto managed prompts executed via `AIPromptRunner`, deriving cost and model IDs from `MJ: AI Prompt Runs` and recording `PromptRunIDs` on ledger proposals (`GeneratorMetadata` / `ProposedPayload`).
  - Added `canon.learning.maxHarnessRefinerCostUSD` setting and pre-call cost-cap enforcement (with Q6 one-call overshoot semantics and stop reporting) plus D33 same-model refusal when falsifier/judge equals proposer.
  - Enforced per-graph `Use` (`Execute`) permission on `CanonConceptProfileBuilder` and `CanonUsageMeasuresProposer` writes, replaced whole-graph `IgnoreMaxRows: true` scans with keyset-paged reads (`AfterKey`), checked `.Success` on every read across all four Wave 6 services and `MemoryToolManager`, and updated `IT225` + added `IT232` live-model verification.
  - Fixed `ExecuteActionWithMiddlewareHooks` to construct a real `RunActionParams` on block and inject governing-policy messages once per action per run.

- 432accc: Canon Post-Merge Follow-Ups Slice 6 (#7254): add `MJ: Graph Contradiction Sweep Verdicts` (`GraphContradictionSweepVerdict`) keyed by graph, pair, and both judge-visible SHA-256 fingerprints with unchanged-pair zero-call skipping, `$2.00` default Strong-tier spend cap + coverage reporting, and disabled scheduled job; record `StoppingDiagnostic` across early sweep exits and document unkeyed-failover fail-closed cost policy; add extracted-vs-persisted drop reconciliation, check-before-call disclosure, and readable `PreSweepContradictsEdges` labels; preserve A69 caller-copy redaction during proposal settlement; extend C15 `MJ: Record Changes` graph-scoped visibility, allow-list redaction, and `RunQuery`/SQL oracle hardening across proposals, proposal sources, and contradiction verdicts; and commit a fresh Strong-tier Gemini live measurement report.
- 1b0908b: Canon Wave 5 (Promotion & Evidence — Slices 5.1–5.6, Frozen Tests #9–#12) and Wave 4 carry-over closures:
  - **Promotion & Evidence (Slices 5.1–5.6, Frozen Tests #9–#12):** deterministic Impact & Confidence scoring (D29); independent AI Reviewer with strict model separation, structured Review Briefs with D41 blind-recommendation sampling & overrule calibration (D33/D41); promotion routing with `Provisional` status, D32 hard auto-approval floor, D30/D41 human-only `MJ: Graph Decision Classes` governance (`MJGraphDecisionClassEntityServer`), D31/D42 approval stamps, D54 canonical note promotion, D61 source-kind defaults; Stewards' Review Queue with D67 `ClusteringEngine` grouping, D41 counts-only Fleet View & D43 sole-source pre-delete warning in Graph Explorer; D34 counterfactual AB/BA replay verification & random holdout; and D37/D63 vector-neighbour contradiction sweep.
  - **Wave 4 carry-over closures & compatibility notes:**
    - `CanonicalizeUndirectedEdgeEndpoints` and `CanonicalGraphEdgeEndpoints` moved from `@memberjunction/core-entities-server` to `@memberjunction/core-entities` (shared by `MJGraphEdgeEntityServer` and `EntityGraphOverlayStore` with no re-exports); hosts importing those symbols from `@memberjunction/core-entities-server` should import them directly from `@memberjunction/core-entities`.
    - Brand-new graph proposals now derive their target graph strictly from the relational `PrimaryScopeEntityID = MJ: Graphs` + `PrimaryScopeRecordID` columns (the `ProposedPayload.graphId` fallback is removed). Legacy proposals recorded before this change with only `ProposedPayload.graphId` and no `MJ: Graphs` scope can no longer be settled or withdrawn by a graph `Approve` holder (no shipped metadata or migration seeds any `AIAgentLearningCycleProposal` rows).
    - `CanonContextResolver.Resolve` now resolves its default provider via `params.Provider ?? GraphEngine.Instance.ProviderToUse`, logs once and fails closed when absent, and records `'entity_match_question_truncated'` in `BudgetStats.CapsHit` when the host-configured `canon.contextResolver.maxEntityMatchQuestionLength` cap (default `2000`) is hit.
    - `SettleProposalFromAgentRequest` now verifies the narrow `GRAPH_PROPOSAL_AGENT_REQUEST_SAVE_SETTLEMENT_OPERATION` scope and computes the settlement decision strictly from the row-locked stored `MJ: AI Agent Requests` row in the active transaction.
    - Pre-A42 `Canon Judged Precision Audit` requests lacking `serverCreated: true` resolve their creator from `MJ: Record Changes` (`Type = 'Create'`) so original raisers can withdraw them.
    - Documented Owner-only access under A39 in descriptions of `Predictive Studio Schema Fingerprint` and `Server Installed Version History`.

- 0d74614: Add unified schema migration and AI-enabled CodeGen output for Canon Waves 6–8: extraction evaluation run and item persistence (`GraphExtractionEvaluationRun`, `GraphExtractionEvaluationItem` with D49/D59/D69 support), per-graph Canon health scorecard runs and typed D50/D51/D47 measures (`GraphScorecardRun`, `GraphScorecardMeasure`), metric threshold triggers and events (`GraphMetricTrigger`, `GraphMetricTriggerEvent` with `RunAsUserID`, `GraphID`, and filtered unique open-breach index), system-only API write flags for the 5 evidence tables (Decision A55), and two `GraphEdge` source/target lookup indexes matching active `GraphEngine` readers.
- f7bacaf: Add Google Chat work surface support (`GoogleChatSurface`) with Google Chat read-only OAuth scopes, add provider-agnostic on-demand connected chat read actions (`List My Connected Chat Channels` and `Read Connected Chat Messages`) across Microsoft Teams, Slack, and Google Chat, add the bounded `WorkSurfacePollScheduledJob` (`ScheduledJobWorkSurfacePoll`) driver and metadata, and bind meeting transcript, meeting provider, and connected chat actions to Chief of Staff.
- 8d49a6c: Hardens Chief of Staff Work Surfaces and Observed Work Activity across migrations, server entity guards, background sync/attention passes, and Explorer UI (F7–F13 + Sponsor Rulings R1–R4):
  - **F7 & F8:** Adds forward migrations `V202612061100` and `V202612061105` (SQL Server + PostgreSQL) to seed owner-only RLS filters and lock down `EntityPermission` rows inline on `MJ: Work Activities`, `MJ: User Work Surface Preferences`, and `MJ: Work Surface Types`, revoke `PUBLIC`, `cdp_Developer`, and `cdp_Integration` `SELECT` on `vwWorkActivities` and `vwUserWorkSurfacePreferences`, revoke `PUBLIC` EXECUTE and align routine EXECUTE privileges on generated work-surface sprocs/functions, disable `TrackRecordChanges` and server caching on both user-scoped tables (in migration + metadata), and clean up pre-existing `RecordChange` rows. Also extends `mj_postgres.py` to emit `ON ROUTINE` and unquoted `PUBLIC` for `GRANT`/`REVOKE EXECUTE`, and adds cross-DB integration bundle `work-surfaces-security` (`IT229`) proving API isolation, raw-SQL DB roles, Remote Operations, and zero `RecordChange` rows on both SQL Server and PostgreSQL.
  - **F9:** Scopes work-surface OAuth account lookups, preference loads, dedupe checks, and pending activity reads to `ownerUser`, documents the narrow `System`-only boundaries, and rejects cross-user reads/writes fail-closed with exact machine-readable error codes.
  - **F10 (R4):** Exposes server Remote Operations (`WorkSurface.DisconnectPreference` and `WorkSurface.DisconnectConnectedAccount`) wired from confirmation-gated Explorer UI controls to atomically purge covered `MJ: Work Activities` rows inside entity transactions while keeping Home Thread notes by default (opt-in `DeleteHomeThreadNotes` restricted to owning user or `System`); retroactively purges rows when toggling direct messages off, deselecting channels, or adding exclusions; re-reads live preference snapshots during sync and attention passes and removes orphan notes on concurrent purge.
  - **F11:** Excludes Microsoft Graph `confidential` and `personal` items (and Google Calendar `confidential` events) by default alongside `private`, adds an R2 raw-body echo guard on injected summarizers, keeps proactive auto-dispatch hard-off by default (`PROACTIVE_AUTO_MODE_GATED_OFF`), and documents sensitivity label coverage and polling delivery mode in `guides/CHIEF_OF_STAFF_GUIDE.md`.
  - **F12 & F13 (R1/R3):** Adds `AdminOptedInByUserID`, `AdminOptedInAt`, and `UserOptedOutAt` columns on `UserWorkSurfacePreference`, seeds the `Work Surface Admin Opt-In` `AuditLogType`, and exposes the `WorkSurface.AdminSetOptIn` Remote Operation (acting user taken strictly from `contextUser`) so enterprise admins (`Owner`) may opt users into Work Surfaces while: (1) showing a visible WHO & WHEN notice on Explorer "What Is Followed", (2) enforcing permanent sticky user opt-out (`ERR_USER_OPTED_OUT_STICKY`, surviving row deletion via `ERR_PREFERENCE_DELETE_DENIED` / `ERR_USER_OPTED_OUT_STICKY_DELETE`, and never stamped by system-initiated disconnects), (3) writing a durable `MJ: Audit Logs` entry fail-closed inside a transaction on every admin opt-in, (4) keeping `MJ: Work Activities` and another person's `MJ: User Work Surface Preferences` row strictly owner-only with zero admin direct read access, (5) keeping direct messages strictly owner-opt-in and preventing admins from pre-selecting channels on create (`ERR_ADMIN_CANNOT_PRESELECT_CHANNELS`), weakening owner exclusions, or widening existing channel lists, (6) enforcing per-surface org-admin daily cost cap ceilings and per-user daily budgets, (7) validating `SelectedChannelsJSON` (refusing DM IDs) and `ExclusionsJSON` fail-closed, and (8) sanitizing/trimming upstream errors and user IDs from job failure summaries.

- 05b3c73: Add the unified `MJ: Meeting Providers` registry (Zoom, Microsoft Teams, Google Meet), nullable `MeetingProviderID` and server-set `ExternalTranscriptKey` columns with filtered unique index on `MJ: Transcripts`, and the per-user connected-account model (`MJ: User Connected Accounts` and server-only encrypted `MJ: User Connected Account Tokens` vault) with Native DB RLS, DB-layer immutability triggers, impersonation guards, and server-side security subclasses.
- f262f8e: Add the core `BaseTranscriptSource` framework (`ZoomTranscriptSource`, `TeamsTranscriptSource`, `GoogleMeetTranscriptSource`, `AttachedFileTranscriptSource`) and `Get Meeting Transcript` action in `@memberjunction/core-actions`, reusing `@memberjunction/ai-bridge-server`'s `ClassifyJoinUrl`, preferring per-user OAuth over org-wide credentials, enforcing base-class host/attendee authorization under org credentials, retrying with capped backoff, and persisting idempotent private transcripts into `MJ: Transcripts`, `MJ: Transcription Runs`, and `MJ: Transcript Segments`.
- 67d5c39: Add MJ Core normalized transcript substrate (`Transcript`, `TranscriptionRun`, `TranscriptSegment`) and pluggable notetaker substrate (`NotetakerType`, `NotetakerTemplate`, `NotetakerSession`, `NotetakerSessionParticipant`, `NotetakerRecordingShard`, `NotetakerNote`) with full CodeGen, PostgreSQL migration, native `sensitive` RLS metadata/reconciliation enrollment, non-destructive re-transcription segment reference resolution, server-side disclosure-before-recording shard enforcement, and PostgreSQL base-view `security_invoker`/`security_barrier` preservation plus live RLS catalog integrity inspection across CodeGen and startup health checks.
- 6e30e7a: Add unified Chief of Staff Waves 4 & 5 MJ Core schema, metadata, CodeGen outputs, channel-policy fallback resolver, and server-side provenance guard (`AIAgentUserPolicy.HomeConversationID` & auto-apply policy fields, normalized `AIAgentUserPolicyCommunicationChannel`, metadata-seeded `ConversationDetailSourceType` + `ConversationDetail.SourceTypeID`/`SourceEntityID`/`SourceRecordID`, `FieldSuggestion` grouping/evidence/undo columns, `CommunicationLog` inbound columns, `CommunicationEndpointPrincipal` verification columns, and `CommunicationSubscription`).
- 2226ab6: Add `MeetingDriverClass` to `MJ: Meeting Providers`, introduce `BaseMeetingProvider` and `ZoomMeetingProvider` (supporting per-user OAuth first and organization-wide Server-to-Server OAuth with organizer-as-host fallback), and register the thin `Create Platform Meeting` core action.
- eb9ec88: Implement Section 8A Wave 9 (first work surfaces & work activity): add `WorkSurfaceType`, owner-only `UserWorkSurfacePreference`, and owner-only observed-reference `WorkActivity` tables with Native DB RLS (`sensitive`) and SQL Server + PostgreSQL migrations, `BaseWorkSurfaceSource` with `MicrosoftMailSurface`, `GmailSurface`, `MicrosoftCalendarSurface`, and `GoogleCalendarSurface`, the disabled-by-default `WorkActivityAttentionPassDriver` scheduled job, disconnect/switch-off purge hooks, and the Chief of Staff "What Is Followed" dashboard page.
- 5dbb9bf: Add `MJ: Meeting Provider Accounts` (`__mj.MeetingProviderAccount`, SQL Server + PostgreSQL) and extract meeting platform infrastructure into a dedicated `@memberjunction/meeting-providers` package (`MeetingProviderEngine`, 4-tier credential resolution precedence, Zoom/Teams/Google Meet recording catalog & bounded SSRF-validated downloads, deterministic path/naming templates, and `MeetingRecordingSyncService` with MJStorage upload & `MJ: Files` registration). Refactor `@memberjunction/core-actions` meeting actions into thin wrappers (`Create Platform Meeting`, `Get Meeting Transcript` with optional `DownloadRecordings`, and new `Sync Meeting Recordings` action) with declarative metadata.
- 8c7acb8: Add Google Gemini speech-to-text (`GeminiSpeechToText`) driver support in `@memberjunction/ai-gemini`, register it in the server bootstrap manifests, add active Google Gemini STT catalog models (`Gemini 3.8 Flash (Speech to Text)` and `Gemini 3.5 Flash-Lite (Speech to Text)`), and wire `Gemini 3.8 Flash (Speech to Text)` as the top-priority candidate in the `Default Speech To Text` prompt with automatic failover to Groq and OpenAI Whisper.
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

- f0cea80: Add upgrade-safe layered Metadata Overrides schema (`Entity.AllowMetadataOverrides` and `MJ: Metadata Overrides`), two-layer fail-closed entity/field security backstop, canonical field-value codec, and save-time/delete-time validation (`MJMetadataOverrideEntityServer`).
  - Adds `Entity.AllowMetadataOverrides` (default-OFF) and enables the curated initial allow-list of 17 non-security configuration/behavioral entities on SQL Server and PostgreSQL.
  - Adds `__mj.MetadataOverride` (`ParentID`, `ApplicationID`, nullable `EntityID`, `EntityName`, `RecordID`, `FieldName`, `OverrideValue`, `StoredCoreValue`, `Status`, `ValidationErrorMessage`, `Reason`, `LastAppliedAt`, `LastCoreChangeDetectedAt`, `LastCoreChangeNotifiedAt`) opting into CodeGen-owned Slice 0 user-audit columns (`__mj_CreatedByUserID`, `__mj_UpdatedByUserID`) via `Entity.Configuration.TrackUserAuditColumns: true`, with layered filtered unique indexes (`UX_MetadataOverride_AppLayer`, `UX_MetadataOverride_InstallLayer`), polymorphic FK metadata, `spDeleteEntityWithCoreDependencies` entity-retirement orphaning, `Manage Metadata Overrides` authorization, entity permissions, and `Metadata Override Alert` notification type.
  - Adds shared authorization/status rules and canonical field-value codec (`SerializeOverrideFieldValue`, `DeserializeOverrideFieldValue`, `AreOverrideFieldValuesEqual`) in `@memberjunction/core-entities`.
  - Adds `MetadataOverrideSecurityPolicy` (hardcoded Layer 2 entity denylist unioned with `SENSITIVE_RLS_ENTITY_NAMES`, Layer 1 `AllowMetadataOverrides` gate, and Layer 3 field exclusions) and `MJMetadataOverrideEntityServer` (3-entrypoint authorization + `ReplayOnly` guard, `ParentID` cycle/target/layer-order enforcement, full cloned-target `ValidateAsync()`, and atomic child re-parenting on `Delete()`).

- eed908a: Predictive Studio PR 5: the agent as a drafter, and Feature Pipelines as a Predictive Studio input.
- 4ba07bc: Predictive Studio ship-readiness (PR 6): the plan card can be approved in Chat (the approve answer is matched to the card it answers, guarded so only the person's own save can approve, claimed once, and resumed without a second run); readiness checks for storage and the ML sidecar with setup guidance; the landing page lists trained models that are not yet published; the approval card renders every hashed plan slice; orchestrator time caps; guard-removal tests; the agent eval suite with its oracles and pass^k verdict; Model Development Agent prompt and metadata fixes; documentation of setup and known issues.
- 35eb436: Implement Slice 1 of the MJ Core Cross-Entity Record Access & Hierarchy RLS Framework:
  - Add the dual-DB core security substrate (`__mj.PrincipalGroupMember`, `__mj.RecordHierarchyClosure`, `__mj.RecordAccessGrant`, `__mj.EntityAccessPolicy`), `Entity.RecordAccessModel` (`'Catalog' | 'LegacyRowFilter' | 'RecordGrant'`) with active-filter fail-closed promotion triggers, `Entity.HasContainmentClosure`, `vwUserEffectivePrincipals` (8 branches excluding `SHARED_ANONYMOUS_USER_ID` across all branches), least-privilege database role grants, and `spDeleteEntityWithCoreDependencies` updates on both SQL Server and PostgreSQL.
  - Register `vwUserEffectivePrincipals` in `DEFAULT_SCHEMA_BOUND_HELPER_VIEWS` / `DEFAULT_SCHEMA_BOUND_HELPER_VIEW_SPECS`, enforce `EnforceRecordAccessModelInvariant`, exclude `RLS_HELPER_VIEW_SOURCE_ENTITIES` from user-row DB RLS across all rollout modes (`off` / `sensitive` / `all`), add typed `EntityRecordAccessModel` / `RecordAccessModel` / `HasContainmentClosure` metadata properties, and support `IEntityFieldHierarchyConfig` and `IEntityAccessPolicyConditionRule` JSON types.
  - Extend `BuildEntityTeardownPlan` and `entity-delete-fk-policy.json` to purge `PrincipalGroupMember.SourceEntityID`, `RecordAccessGrant.SourceEntityID`, and `EntityAccessPolicy.SourceEntityID` before nullable reference unlinks on app removal or entity deletion.

- 9d8af7d: Implement Slice 3 declarative record access compilers, validation, and template verification:
  - Add fail-closed `recordAccessPolicyValidation` + `MJEntityAccessPolicyEntityServer` validation (`ConditionRulesJSON` scalar AST, `VisibilityTierMapJSON` 0..3 validation, `MaintainClosure` hierarchy metadata validation) and register in `ServerBootstrap` / `ServerBootstrapLite` manifests.
  - Implement dual-dialect `MaintainClosure` (`ClosureInheritanceColumn` and structured subtree-cutting `ClosureInheritanceCondition`) and consolidated Tier-1 `EntityAccessPolicy` (`Owner`, `Company`, `Organization`, `TeamJoin`) trigger compilation, hash-based warm-twice drift checking, and `HasContainmentClosure` syncing in `@memberjunction/codegen-lib` (`ReconcileDeclarativeRecordAccess` wired into `ReconcileRLSEnforcement`).
  - Add canonical `GeneratePolymorphicAttachmentFilter` / `CompileRecordGrantAccessPredicate` compilers and `--check-rls-templates` verification flag to `mj rls reconcile` with query-time `Containment` and cross-entity `ParentInherit` predicates classified `Native / Native` on SQL Server and PostgreSQL.
- 93c92f6: Add metadata-driven `MJ: User Connected Account Types`, migrate `MJ: User Connected Accounts` to mandatory `TypeID` + `Label`, introduce owner-only polymorphic `MJ: User Connected Account Bindings` with fail-closed enforcement across resolvers, and add the top-level "My Connected Accounts" Explorer app plus mirrored agent Connected Accounts tab.

### Patch Changes

- 879b310: Add governed Field Suggestions actions (Suggest Field Change, Accept/Reject/Undo Field Suggestion, atomic Accept/Reject Suggestion Group), server-side provenance/grouping/evidence/undo lifecycle enforcement, fail-closed own-task auto-apply policy evaluation and non-widening guards, and multi-suggestion UI coalescing with permission-checked evidence chips and undo controls (tracking #7139).
- 23f0b1d: Harden meeting transcript sources, meeting providers, and notetaker server operations (F22–F26):
  - **F22**: Enforce verified identity matching and invited-attendee authorization across Zoom (manual-approval registrants only, paginated; excluding auto-approval self-registrants, PMI, and unpinned recurring series), Microsoft Teams, and Google Meet (authoritative joined-participant Calendar lookup with ±2h occurrence window); derive Google delegation subject strictly server-side from `contextUser` and connected accounts; enforce non-Owner immutability on `MJ: Users.Email`; export `RunHostOwnedScheduledTranscriptFetch` library entry point ready for scheduled-job wiring.
  - **F23**: Expose `Notetaker.*` lifecycle entry points (`StartSession`, `IngestShard`, `AppendScratchpadAnchor`, `FinalizeAndTranscribe`, `GenerateEnhancedNotes`, `PublishNoteToArtifact`) as typed `BaseRemotableOperation` Remote Operations (`RequiredScope = 'entity:update'`, `DisallowMagicLinkScope = true`, sanitized non-policy errors), register them in `ServerBootstrap` and `ServerBootstrapLite`, and restrict transitions past `'Preparing'` to authorized server operations. `Notetaker.StartSession` is the sole create path for new `MJ: Notetaker Sessions` records.
  - **F24**: Protect `OwnerUserID`, `AudioRetentionPolicy`, and `VisibilityScope` on `MJNotetakerSessionEntityServer`, fail closed when user context is missing on `MJNotetakerRecordingShardEntityServer`, enforce entity server guards independent of provider type, and add an opt-in `EnforceSyncValidateOnTransactionVariable` hook on `BaseEntity` (enabled only on `MJUserEntityServer`, `MJNotetakerSessionEntityServer`, and `MJNotetakerRecordingShardEntityServer`) so `TransactionVariable` substitution cannot bypass synchronous server invariants without adding repo-wide transaction-group overhead.
  - **F25**: Verify `contextUser` Read permission on target `(HostEntityID, HostRecordID)` records using shared `BuildValidatedHostRecordWhereClause` in `@memberjunction/core` before linking transcripts or starting notetaker sessions (validating initial participants prior to persisting a `'Recording'` session).
  - **F26**: Validate `LocalWhisperSpeechToText` loopback hosts at call time and label local STT runs accurately; bound client-supplied `DisclosurePostedAt`, shard `RecordedAt`, and `AudioDeleteAfterAt` (90-day ceiling) against server time; redact raw upstream HTTP error bodies from caller-facing errors; withhold `StartURL` when an Owner creates a meeting on behalf of another host; deduplicate attached-file transcript imports; consolidate shared provider parsing and retry helpers into base classes.

- 7322840: Add Wave 10 chat work-surface drivers (`SlackSurface` and `TeamsChatSurface`) under `BaseWorkSurfaceSource` with fail-closed per-channel selection, separate opt-in `IncludeDirectMessages` switch, pre-write exclusions, HMAC-SHA256 Slack signature + replay-window verification, Microsoft Graph `clientState` verification, and channel member identity resolution for Collaboration space channel bindings (MJ PR #7139 Section 8A / Wave 10).
- f1087c9: Add multimodal decision-model classification (`DecisionTaxonomyClassifier`, `ClassifierKey: 'DecisionTaxonomy'`) to the Content Pipeline `TagStage`, enabling single-pass classification of raw video, audio, images, PDFs, and text into governed `MJ: Tags`, closed-set `MJ: Content Item Attributes`, and ingestion triage flags via `AIDecisionRunner` / `GeminiDecision` (`gemini-decision-1`), plus optional `ShadowDecisionClassifier` evaluation via `StartShadowDecision`.
- 628b0c5: Restore the `BettyAction` barrel export in `@memberjunction/core-actions` (omitted in `60d92ca53a`) and regenerate the `@memberjunction/server-bootstrap` and `@memberjunction/server-bootstrap-lite` class-registration manifests so `ClassFactory` resolves `DriverClass = "BettyAction"`.
- 1b9337e: Harden conversation read and write authorization across conversation-family entities, child records, single-record resolvers, saved queries, mention notifications, and PostgreSQL caller SQL screening. Add `Feedback Reviewer` and audited `Support & Compliance` roles, scope feedback queries to the caller unless holding `Feedback Reviewer`, and remove default `Developer`/`Integration` grants on conversation-family entities.
- 35a7a9b: Add Live Call Agent Phase 2 reusable Two-Level Cards Channel, strict CSS-token-only DOMPurify sanitizer, RLS + provenance verification, and rich widget chrome/event props:
  - Two-level `Cards` channel contract (`RealtimeCard`, `RealtimeCardKind`, `RealtimeCardEntityLink`, `RealtimeCardProposedAction`, `CardsChannelState`), pure reducers (`DedupeKey` upsert preserving pin/feedback, dismiss, thumbs up/down, bounded 50-card cap), and reactive `CardsChannelStateEngine`.
  - Level 2 strict DOMPurify HTML sanitizer (`SanitizeRealtimeCardHtml`, `SanitizeRealtimeCardStyleValue`, `MJSafeRealtimeCardHtmlPipe`) enforcing a strict tag/attribute allowlist and `--mj-*` CSS custom-property-only color guard.
  - Server-side `CardsChannelServer` (`IRealtimeChannelServerDataAware`) with `RealtimeSessionProvenanceRegistry`, `ValidateRealtimeCardEntityLinks` (entity metadata + `CanRead` + live RLS `RunView` as `contextUser` + session provenance), and `ValidateRealtimeCardLinks` GraphQL query.
  - Client-side `RealtimeCardsChannel` (`DisplayPolicy: 'on-demand'`, `DefaultAvailability: 'opt-in'`, `MaxExposure: 'state'`, agent verbs + `InvokableBy: 'user'` verbs) and `--mj-*` tokenized `RealtimeCardsSurfaceComponent` / `RealtimeCardItemComponent` with CSS containment and `[data-mj-action-id]` delegation.
  - Extended `RealtimeUiInputs` / `ResolveRealtimeUi` (`showHeader`, `showOrb`, `showTranscript`, `showComposer`, `showChannelTabs`, `surfaceOnly`), narrowing inputs, and router-free semantic events (`OpenEntityRecord`, `OpenApp`, `OpenUrl`, `RunProposedAction`) forwarded cleanly through `<mj-realtime-session-overlay>` and `<mj-realtime-widget>`.
- 395ee43: Implement Live Call Agent Phase 3 for Browser Notetaker Studio: add dual-track `BrowserNotetakerMediaHost.CreateRealtimeAudioTap()` with RMS VAD hysteresis and WebRTC stream mixing without touching `MJOPUS1` shards, add org-gated Live Call Agent multi-agent picker (`DefaultAgentResolver` + `UserInfoEngine` persistence) and side-by-side silent Live Cards rail in `<mj-notetaker-studio>`, wire L3 `NotetakerStudioResourceComponent` navigation and confirmation handlers, and add post-call `LoadNotetakerSessionCardContext` + `AttachLiveAgentSession` verified card citations in `BaseNotetaker`.
- 8755efd: Add `MetadataOverrideApplierService`, topological layered conflict engine (`EvaluateMetadataOverrideState`), pinned cross-process advisory locking (`sp_getapplock` / `pg_advisory_lock`), `BasePostMigrationTask` / `RunPostMigrationTasks` extension point, OpenApp install/upgrade/remove override reconciliation and cleanup, `MJServer` pre-listen startup guarantee and Admin "Apply Now" GraphQL mutation, and CLI Redis peer entity invalidation fan-out (Slice 4).
- 7bb3e24: Refresh committed class-registration and lazy-feature manifests (`pnpm run mj:manifest`) to pick up `AdminMetadataOverridesResource` and the combined `#7429`/`#7405` registration counts (`1700` / `1506`).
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
- Updated dependencies [ef43d91]
- Updated dependencies [568b9e2]
- Updated dependencies [8600c9c]
- Updated dependencies [24fdcd5]
- Updated dependencies [1b0908b]
- Updated dependencies [0d74614]
- Updated dependencies [27ecc39]
- Updated dependencies [e75d0be]
- Updated dependencies [825c48c]
- Updated dependencies [1ea9250]
- Updated dependencies [b2939c5]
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
- Updated dependencies [f262f8e]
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
- Updated dependencies [f1087c9]
- Updated dependencies [c42ab64]
- Updated dependencies [5a9518a]
- Updated dependencies [f3ff22c]
- Updated dependencies [32469cb]
- Updated dependencies [1cab9bb]
- Updated dependencies [145b3d3]
- Updated dependencies [5dbb9bf]
- Updated dependencies [e384333]
- Updated dependencies [a1b86fd]
- Updated dependencies [b122654]
- Updated dependencies [26982e7]
- Updated dependencies [ada1a82]
- Updated dependencies [628b0c5]
- Updated dependencies [d764d60]
- Updated dependencies [5553c61]
- Updated dependencies [89009c8]
- Updated dependencies [b2e0916]
- Updated dependencies [87241a9]
- Updated dependencies [191bae5]
- Updated dependencies [b770f6c]
- Updated dependencies [a116cdc]
- Updated dependencies [7394157]
- Updated dependencies [d90783b]
- Updated dependencies [8a333a1]
- Updated dependencies [f6745b1]
- Updated dependencies [1bcdb52]
- Updated dependencies [2e9a707]
- Updated dependencies [81e3736]
- Updated dependencies [68eebaa]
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
- Updated dependencies [4a65bd8]
- Updated dependencies [d8eb1cf]
- Updated dependencies [f0cea80]
- Updated dependencies [8755efd]
- Updated dependencies [b063e05]
- Updated dependencies [23e6b45]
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
- Updated dependencies [acd8cdf]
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
- Updated dependencies [47c9ffc]
- Updated dependencies [9a42cb2]
- Updated dependencies [c9ee74d]
- Updated dependencies [1b6a130]
- Updated dependencies [9240cb4]
- Updated dependencies [6cc2e49]
- Updated dependencies [7b46cd2]
- Updated dependencies [684ee11]
- Updated dependencies [93c92f6]
- Updated dependencies [4abeff5]
  - @memberjunction/core@6.3.0-edge.4
  - @memberjunction/core-entities-server@6.3.0-edge.4
  - @memberjunction/ai-engine-base@6.3.0-edge.4
  - @memberjunction/ai-agents@6.3.0-edge.4
  - @memberjunction/scheduling-engine@6.3.0-edge.4
  - @memberjunction/core-actions@6.3.0-edge.4
  - @memberjunction/core-entities@6.3.0-edge.4
  - @memberjunction/server@6.3.0-edge.4
  - @memberjunction/ai-core-plus@6.3.0-edge.4
  - @memberjunction/ai-agent-manager@6.3.0-edge.4
  - @memberjunction/ai-prompts@6.3.0-edge.4
  - @memberjunction/codegen-lib@6.3.0-edge.4
  - @memberjunction/communication-engine@6.3.0-edge.4
  - @memberjunction/feature-pipelines@6.3.0-edge.4
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.4
  - @memberjunction/predictive-studio@6.3.0-edge.4
  - @memberjunction/generic-database-provider@6.3.0-edge.4
  - @memberjunction/content-pipeline@6.3.0-edge.4
  - @memberjunction/actions-content-autotag@6.3.0-edge.4
  - @memberjunction/ai-vectors-pgvector@6.3.0-edge.4
  - @memberjunction/search-engine@6.3.0-edge.4
  - @memberjunction/communication-types@6.3.0-edge.4
  - @memberjunction/communication-ms-graph@6.3.0-edge.4
  - @memberjunction/computer-use-engine@6.3.0-edge.4
  - @memberjunction/testing-engine@6.3.0-edge.4
  - @memberjunction/messaging-adapters@6.3.0-edge.4
  - @memberjunction/ai-llamacpp@6.3.0-edge.4
  - @memberjunction/ai-openai@6.3.0-edge.4
  - @memberjunction/testing-integration@6.3.0-edge.4
  - @memberjunction/meeting-providers@6.3.0-edge.4
  - @memberjunction/ai-gemini@6.3.0-edge.4
  - @memberjunction/ai-groq@6.3.0-edge.4
  - @memberjunction/ai-openrouter@6.3.0-edge.4
  - @memberjunction/task-graph@6.3.0-edge.4
  - @memberjunction/ai-lmstudio@6.3.0-edge.4
  - @memberjunction/ai-mistral@6.3.0-edge.4
  - @memberjunction/video-studio@6.3.0-edge.4
  - @memberjunction/ai-vertex@6.3.0-edge.4
  - @memberjunction/geo-core@6.3.0-edge.4
  - @memberjunction/actions-base@6.3.0-edge.4
  - @memberjunction/ai-xai@6.3.0-edge.4
  - @memberjunction/storage@6.3.0-edge.4
  - @memberjunction/ai-huggingface@6.3.0-edge.4
  - @memberjunction/feature-pipelines-engine@6.3.0-edge.4
  - @memberjunction/rubrics@6.3.0-edge.4
  - @memberjunction/react-linter@6.3.0-edge.4
  - @memberjunction/ai-agent-harness@6.3.0-edge.4
  - @memberjunction/database-designer-actions@6.3.0-edge.4
  - @memberjunction/database-designer-core@6.3.0-edge.4
  - @memberjunction/ai-form-builder@6.3.0-edge.4
  - @memberjunction/tag-engine-base@6.3.0-edge.4
  - @memberjunction/ai-recommendations-rex@6.3.0-edge.4
  - @memberjunction/ai-bridge-livekit@6.3.0-edge.4
  - @memberjunction/ai-bridge-ringcentral@6.3.0-edge.4
  - @memberjunction/ai-bridge-teams@6.3.0-edge.4
  - @memberjunction/ai-bridge-twilio@6.3.0-edge.4
  - @memberjunction/ai-bridge-vonage@6.3.0-edge.4
  - @memberjunction/ai-bridge-server@6.3.0-edge.4
  - @memberjunction/remote-browser-selfhost@6.3.0-edge.4
  - @memberjunction/remote-browser-server@6.3.0-edge.4
  - @memberjunction/ai-reranker@6.3.0-edge.4
  - @memberjunction/ai-segmentation@6.3.0-edge.4
  - @memberjunction/ai-vector-dupe@6.3.0-edge.4
  - @memberjunction/ai-vectors-memory@6.3.0-edge.4
  - @memberjunction/ai-vectors-memory-server@6.3.0-edge.4
  - @memberjunction/ai-vectors-pinecone@6.3.0-edge.4
  - @memberjunction/ai-vectors-qdrant@6.3.0-edge.4
  - @memberjunction/ai-vectors-sqlserver@6.3.0-edge.4
  - @memberjunction/actions-apollo@6.3.0-edge.4
  - @memberjunction/actions-bizapps-accounting@6.3.0-edge.4
  - @memberjunction/actions-bizapps-crm@6.3.0-edge.4
  - @memberjunction/actions-bizapps-formbuilders@6.3.0-edge.4
  - @memberjunction/actions-bizapps-lms@6.3.0-edge.4
  - @memberjunction/actions-bizapps-social@6.3.0-edge.4
  - @memberjunction/actions@6.3.0-edge.4
  - @memberjunction/actions-peopledatalabs@6.3.0-edge.4
  - @memberjunction/action-runtime-host@6.3.0-edge.4
  - @memberjunction/archiving-action@6.3.0-edge.4
  - @memberjunction/archiving-engine@6.3.0-edge.4
  - @memberjunction/auth-providers@6.3.0-edge.4
  - @memberjunction/entity-communications-base@6.3.0-edge.4
  - @memberjunction/communication-sendgrid@6.3.0-edge.4
  - @memberjunction/content-autotagging@6.3.0-edge.4
  - @memberjunction/diagnostics-server@6.3.0-edge.4
  - @memberjunction/doc-utils@6.3.0-edge.4
  - @memberjunction/encryption@6.3.0-edge.4
  - @memberjunction/external-data-sources@6.3.0-edge.4
  - @memberjunction/external-data-source-databricks@6.3.0-edge.4
  - @memberjunction/external-data-source-mongodb@6.3.0-edge.4
  - @memberjunction/external-data-source-mysql@6.3.0-edge.4
  - @memberjunction/external-data-source-oracle@6.3.0-edge.4
  - @memberjunction/external-data-source-postgres@6.3.0-edge.4
  - @memberjunction/external-data-source-sqlserver@6.3.0-edge.4
  - @memberjunction/external-data-source-snowflake@6.3.0-edge.4
  - @memberjunction/health@6.3.0-edge.4
  - @memberjunction/integration-actions@6.3.0-edge.4
  - @memberjunction/integration-engine@6.3.0-edge.4
  - @memberjunction/data-context-server@6.3.0-edge.4
  - @memberjunction/queue@6.3.0-edge.4
  - @memberjunction/excel-addin-server@6.3.0-edge.4
  - @memberjunction/record-cloning-base@6.3.0-edge.4
  - @memberjunction/record-cloning@6.3.0-edge.4
  - @memberjunction/record-comparison@6.3.0-edge.4
  - @memberjunction/record-set-processor@6.3.0-edge.4
  - @memberjunction/rubrics-base@6.3.0-edge.4
  - @memberjunction/scheduling-actions@6.3.0-edge.4
  - @memberjunction/scheduling-engine-base@6.3.0-edge.4
  - @memberjunction/server-extensions-core@6.3.0-edge.4
  - @memberjunction/templates@6.3.0-edge.4
  - @memberjunction/web-search-engine@6.3.0-edge.4
  - @memberjunction/work-queue-engine@6.3.0-edge.4
  - @memberjunction/work-queue-samples@6.3.0-edge.4
  - @memberjunction/work-queue-server@6.3.0-edge.4
  - @memberjunction/esignature@6.3.0-edge.4
  - @memberjunction/ai-anthropic@6.3.0-edge.4
  - @memberjunction/ai-assemblyai@6.3.0-edge.4
  - @memberjunction/ai-azure@6.3.0-edge.4
  - @memberjunction/ai-bedrock@6.3.0-edge.4
  - @memberjunction/ai-betty@6.3.0-edge.4
  - @memberjunction/ai-betty-bot@6.3.0-edge.4
  - @memberjunction/ai-blackforestlabs@6.3.0-edge.4
  - @memberjunction/ai-provider-bundle@6.3.0-edge.4
  - @memberjunction/ai-cerebras@6.3.0-edge.4
  - @memberjunction/ai-cloudflare@6.3.0-edge.4
  - @memberjunction/ai-cohere@6.3.0-edge.4
  - @memberjunction/ai-deepinfra@6.3.0-edge.4
  - @memberjunction/ai-elevenlabs@6.3.0-edge.4
  - @memberjunction/ai-fireworks@6.3.0-edge.4
  - @memberjunction/ai-heygen@6.3.0-edge.4
  - @memberjunction/ai-inception@6.3.0-edge.4
  - @memberjunction/ai-inworld@6.3.0-edge.4
  - @memberjunction/ai-local-embeddings@6.3.0-edge.4
  - @memberjunction/ai-minimax@6.3.0-edge.4
  - @memberjunction/ai-ollama@6.3.0-edge.4
  - @memberjunction/ai-siliconflow@6.3.0-edge.4
  - @memberjunction/ai-systemone@6.3.0-edge.4
  - @memberjunction/ai-zhipu@6.3.0-edge.4
  - @memberjunction/esignature-docusign@6.3.0-edge.4
  - @memberjunction/esignature-dropboxsign@6.3.0-edge.4
  - @memberjunction/esignature-pandadoc@6.3.0-edge.4
  - @memberjunction/diagnostics@6.3.0-edge.4
  - @memberjunction/dynamic-packages@6.3.0-edge.4

## 6.3.0-edge.3

### Minor Changes

- f1c190c: BaseAgent Refactor Slice s13: Add `AIAgentStepType` metadata table and `StepTypeID` foreign keys (`AIAgentRunStep`, `AIAgentStep`) with `'Custom'` step type support, seed the 14 built-in step types in `metadata/agent-step-types`, introduce `BaseAgentStepHandler` and `AgentStepTypeRegistry` (Extension Point #1) replacing hardcoded step switches and type casts, wire per-agent `helperPlugins` resolution (Extension Point #3) with admin-only write checks and hard rejection of code-only security seams (`limits`, `actionPolicy`), and add comprehensive extension-point tests.
- bed80a1: BaseAgent Refactor Slice s14: Add 3-table `IAgentConfiguration` settings cascade (`AIAgent.Configuration`, `AIAgentCategory.DefaultConfiguration`, `AIAgentType.DefaultAgentConfiguration`) with additive SQL backfill migration, lockstep `IAgentConfiguration` JSONType contract & tolerant parser, metadata deprecation of 49 `AIAgent` + 7 `AIAgentType` legacy columns (slated for v7.0 removal), bidirectional dirty-field sync in `MJAIAgentEntityServer` & new `MJAIAgentTypeEntityServer`, and full 3-table narrow-only cascade resolution in `AIEngineBase.ResolveEffectiveAgentProperties` and `AgentRunSetupHelper`.
- e7a45da: Wave 0.1 Canon Full-Run Schema: adds `GraphPermission`, `SearchScopeGraph`, `AIAgentNoteSource`, `AIAgentLearningCycleProposal`, `AIAgentLearningCycleProposalSource`, `AIAgentContextItem`, additive Canon/learning/graph columns (`Provisional` status, concept effective dates, edge authority tier override, graph stale/non-human publish policies, `AIAgent.AllowInFlightMemorySearch`), SQL Server and PostgreSQL migrations, `spDeleteEntityWithCoreDependencies` updates, CodeGen entity/GraphQL/Angular artifacts, `IAgentContextItemDetails` JSONType, and polymorphic FK metadata bindings.
- 0dafd1c: Wave 0.2 Canon Metadata: seeds `AuthoritativeFor` edge type and `MJ: Content Sources` / `MJ: Content Items` → `MJ: Graph Concepts` endpoints (D17), registers the `Graph Permissions` permission domain and `MJGraphPermissionProvider` in `@memberjunction/core-entities` and bootstrap class manifests (D3), adds D4 default `UI` Read access on `MJ Canon` paired with the `UI: Accessible Graphs` fail-closed RLS filter and graph type table permissions, and seeds D30 `Knowledge Hub` autonomy settings defaulting every decision class to `Review` with switched-off capabilities disabled.
- 082de8a: Replace rule-based concept synthesis in ContentPipeline `GraphStage` with model extraction via the `Graph Concept Extraction` managed prompt (D56): opaque section/item provenance aliases, every extracted concept and edge written `Proposed`, strict output validation that rejects over-length or malformed entries instead of truncating them, and a prompt whose untrusted data (section text, title, heading path, tags, URL, file type, existing concepts) sits in data blocks it cannot close. No model configured means `Outcome.Skipped` with no writes (D58); a provider failure is a failure that carries its spend (`GraphModelExtractionError`); an unparseable or fully rejected response is flagged `ExtractionFailed`; an unknown call cost is reported as `null`, never 0. The AI configuration decides sampling parameters. Removes the unused rule-based clustering (`ConceptSeedClustering`, `SynthesizeCluster`), updates the `IContentSourceGraphOverlayConfig` JSON type (`MaxCostPerRunUSD`, `AIConfigurationID`, `ExtractionPromptName`), adds per-section content-hash caching and per-source cost caps, dual-DBMS deterministic (`IT201`) and live-model (`IT202`) wave 1b checks, and an SG5 replay recorded through the product extractor with its recorder committed.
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

- 09041a8: Two login Access drivers open a cookie session for a members-only site, with the user name and password from MJ: Credentials (mapped by `Configuration.AccessCredentials`, as for `Credential`) and the rest from the source's settings.

  `FormLogin` posts the login form through `network-utils`' `HttpRequest` with the SSRF guard on every hop (`HttpResponse.SetCookies` keeps each `Set-Cookie` header on its own; `SafeFetch` / `HttpRequest` gain an `OnRedirect` hook that sees each redirect and may change the next request), keeping cookies in a `tough-cookie` jar (RFC 6265 matching, public suffixes refused) (optionally after a GET of the login page for its cookies and hidden fields, as a form or JSON, with `LoginUsernameField` / `LoginPasswordField` / `LoginExtraFields`, and `LoginSuccessMarker` / `LoginFailureMarker`), following redirects through the SSRF guard and keeping their cookies. `BrowserLogin` drives the login page in the Headless renderer's browser (pre-click, user name, continue, password, submit, confirm, success selector, cookie marker). Both return the session for `SessionOrigins` (default the source's origin) as one `Cookie` header per origin in the new `AccessArtifact.OriginHeaders` (read with `AccessHeadersFor` in content-pipeline-base; every consumer of a session uses it), so a host-only or `Secure` cookie never reaches another origin and same-named cookies of different origins both survive; it expires with the first cookie or `SessionTtlMinutes`. A FormLogin seed GET that answers an error fails the login before anything is posted; a relative `LoginActionURL` resolves against the seed's final URL; a login that runs out of time reports a timeout. `BrowserLogin` checks every redirect hop against the SSRF guard (a redirected navigation becomes a checked navigation; no request that still carries its body, navigation or script fetch, is followed by a 307/308 to another origin, so credentials are never re-posted to another site; a hop to another origin drops the browser's cookie and authorization headers; other requests' redirects are followed hop by hop) and refuses WebSockets, which request routing does not see. `LoginCookieMarker` is checked against the cookies that go to the session's origins; a login whose session lives only in `localStorage` is accepted; an already-cancelled request starts no browser. It also puts the browser's storage state, cut to the session's origins (their cookies and `localStorage`; an identity provider's own cookies stay behind), in `AccessArtifact.Extensions.StorageState` (`SessionStorageState` in content-pipeline-base), and the `Headless` renderer restores it, cookies and localStorage, into each page on the session's origins: the cookies host-only, for the access hosts only. The renderer also forwards no cookie or authorization header on a subresource redirect to another origin, keeps settling (`WaitSelector`, `ScrollToBottom`) within `TimeoutMs` and the cancel signal (a `WaitSelectorTimeoutMs` of 0 or less means the default), and reads a page with no `<body>`. `SafeFetch` releases a redirect's body before calling `OnRedirect` (no socket is held when the hook refuses), and headers `OnRedirect` returns are kept under `StripHeadersOnCrossOriginRedirect`. The server-bootstrap class manifest registers both drivers.

  The `Headless` renderer loads a frame whose navigation redirects to another origin in that origin (the frame is sent on, never served the other origin's page under its own address). Restored session cookies are matched to hosts without regard to case and kept to the schemes the access origins allow (a host reached only over https gets them `Secure`; a `Secure` cookie is not restored for an http-only host), and the session's `Cookie` header is left to the browser only for the origins (scheme and host) those cookies go to. `SafeFetch` strips headers on a hop away from the origin they were chosen for, so an `OnRedirect` hook's headers for B never return to A on A → B → A.

- 77de7d0: Add the `[__mj].[RecordArtifact]` polymorphic join table (SQL Server + deterministic PostgreSQL parity), register `EntityIDFieldName='EntityID'` on `MJ: Record Artifacts.RecordID`, update `spDeleteEntityWithCoreDependencies`, generate `MJRecordArtifactEntity` with synchronized server resolvers, Explorer form registrations, and bootstrap class-registration manifests, add default entity-level Read/Update permission delegation fallback and batched `DelegateEntityID` permission filtering (`FilterArtifactsByPermissionBatch` / `FilterReadableArtifactIDsBatch`) in `ArtifactPermissionEngine`, add `PromoteNoteToArtifact` / `LinkArtifactToRecord` in `@memberjunction/core-entities`, add the `DocRecordLink` ↔ `MessageCitation` / `MJ: Artifact Uses` citation unification bridge (`doc-citation-bridge.ts`) in `@memberjunction/ai-core-plus`, and add reusable `@memberjunction/ng-artifacts` primitives (`MJArtifactSlideoverService`, `<mj-artifact-slideover>`, `<mj-record-docs-list>`, and `<mj-embedded-doc-panel Mode="compact" | "full">`).

### Patch Changes

- 574531f: Complete `IAgentConfiguration` cascade wiring and strict `BaseAgentID` narrowing with the admin-only `Configuration.allowWidenFromBase` rebase escape hatch:
  - **Schema & Types:** Added `allowWidenFromBase?: boolean | null` to `IAgentConfiguration` (synced into `@memberjunction/ai-core-plus` and `MJCoreEntities` generated types) and validated it in `ValidateAgentConfigurationJson`.
  - **Rebase-Aware Cascade Fold & All 12 `payload.*` Properties:** Shared `FoldRebaseAwareChain` and narrowing helpers (`IntersectPayloadPathSets`, `NarrowPayloadScope`, `NarrowAttachmentRootPath`, `NarrowScopeConfigObjects`) in `@memberjunction/ai-core-plus`; wired rebase-aware narrowing across `BaseAIEngine.ResolveEffectiveAgentProperties`, `ResolveAgentRunLimits`, `AgentTreeBudgetTracker.ResolveEffectiveMaxIterationsPerRun`, additive `StartingPayloadValidationSchemas` / `FinalPayloadValidationSchemas`, `ScopeConfig`, `ArtifactCreationMode`, `AttachmentRootPath`, `MessageMode`, memory/context ceilings, `AutoArchiveEnabled`, `AgentTypePromptParams` gates (`enableHandoff`, `enableTaskGraphs`), and all 5 relational grant resolvers (`Actions`, `Relationships`/`SubAgents`, `Skills`, `ClientTools`, `Modalities`).
  - **Save-Time Alignment & Relational Join Guards:** Locked `allowWidenFromBase` to administrators, enforced non-widening for all users (including administrators) on derived agents unless `allowWidenFromBase: true`, kept `Isolation` minimums / transitive `CanRun` / `..` traversal rejection / `mj.config.cjs` ceilings unconditional, validated cross-cascade `MinExecutionsPerRun <= MaxExecutionsPerRun`, and added server entity validation hooks on `MJ: AI Agent Actions`, `Relationships`, `Skills`, `Client Tools`, and `Modalities`.
  - **Runtime Call Sites & Source-Scan Ratchet:** Completed runtime wiring (`AgentPayloadHelper` multi-schema validation, `AgentSkillsHelper`, `AgentContextAssembler`, `sub-agent-consult.ts`) and added a structural source-scan ratchet test preventing future direct reads of deprecated `AIAgent` config columns outside `SafeResolveEffectiveAgentProperties`.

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

- c1bcf3e: Add pure `BaseCanonMemberAdapter` subclasses for all 11 F1 Canon member entities, `CanonMemberAdapterRegistry` core-override guards, fingerprinted `Stale` detection, and Decision D20 `StaleMemberPolicy` enforcement across `GraphEngine` and `QueryMetadataEdgeProvider`, and refresh server bootstrap class-registration manifests.
  - Adapter admission applies in every graph, not only `MJ Canon`; stale members render with their approved snapshot name and a `Stale — update pending review` badge (`FormatGovernedNodeLabel`) in the Canon document.
  - Decision D53 (`MJ: Actions`): any action carrying code (`Generated`/`Runtime` type, stored `Code`, or `RuntimeActionConfiguration`) is Canon only when `Active` and `CodeApprovalStatus = 'Approved'`; hand-written `Custom` actions are Canon when `Active`. Field-bag rows missing the approval columns fail closed to `Proposed`.
  - `MJActionEntityServer` decides whether an action carries code from both its stored and new values, so flipping `Type` to `Custom` (with or without a `Code` edit) resets approval to `Pending`, `Custom` actions with code get the same self-approval refusal and server stamping, and actions with no code clear client-sent approval stamps (`CodeApprovedByUserID`, `CodeApprovedAt`).
  - Known limit: actions are not fingerprinted, so an action never reports `Stale`.
  - Decision D55: a query, component, user view or dashboard marked Approved with no fingerprint on record (approved before fingerprints existed, or seeded by a migration) evaluates `Approved`. The first time the server evaluates it, `CanonFingerprintRecording` asks the registered `BaseCanonFingerprintRecorder` (`CanonFingerprintRecorderServer` in `@memberjunction/core-entities-server`) to record the fingerprint of the definition as it stands then on the server's own provider with bounded concurrency, retrying if a write returns `false` and without caching a missing recorder. The entity's server class (`RecordMissingApprovedFingerprintAsync`) writes it marked `recorded-after-approval:` without touching the approver, the approval time or the status (skipping `MJ: User Views` saves that would mutate `WhereClause` via Smart Filter regeneration); no schema change.
  - Non-approving definition edits to an `Approved` row with no stored fingerprint (`MJ: Queries`, `MJ: Query SQLs`, `MJ: Query Parameters` via new `MJQueryParameterEntityServer`, `MJ: Components`, `MJ: User Views`, `MJ: Dashboards`) record the pre-write stored definition's marked fingerprint first so the edited row immediately evaluates `Stale` and leaves `CanonContext`.
  - `GenericDatabaseProvider.ValidateQueryApprovalAsync` (`RequireApproved`) invokes and awaits server fingerprint recording for an `Approved` query lacking a fingerprint and re-reads the stored approval before comparing, allowing unedited seeded queries to execute while refusing post-edit runs.
  - IT198 (`canon-wave1-u1`) adds U1.3 (D53 action approval), U1.4 (D55 with structural `ChangesJSON` parsing), and U1.5 (Findings 62 and 63).
  - D55 metadata-push ruling: a metadata push (`mj sync push`, and `mj sync watch`) delivers seeded content, so it is not an edit. `PushService` opens the explicit server operation `MetadataSync.Push` (`RunAsMetadataPush` / `IsMetadataPushInProgress` in `@memberjunction/core-entities-server`) around each record save and delete it makes, and around the `?create` lookup records it writes. Inside it the pre-edit fingerprint recording, and the parent recording before a dialect or parameter row edit, are skipped. An unrecorded approved query a push changes stays approved, and the server records the pushed definition at its first evaluation. Writes made for a user (through the client boundary, or by an agent's action) still record first. A test scans the source tree so nothing else opens the operation.
  - Release note (follows from D20): a push that changes the definition (SQL, dialect or parameter rows) of a seeded approved query that already has a fingerprint leaves it `Stale`. It is refused wherever an approved query is required (`RequireApproved`, `CanonContext`) until it is re-approved, unless the files carry the new approval.
  - Finding 74: the D55 recording write is conditional. It runs the provider's locked concurrency check (`ConcurrencyCheck: 'enforce'`, baseline `ApprovedFingerprint: null`), so a fingerprint recorded after the evaluation read the row is never replaced. A query's "save in progress" marker is carried on that save's own async call chain, not shared process-wide. Dialect and parameter rows decide from their stored `QueryID` as well as the new one.
  - Finding 76: `CanonFingerprintRecorderServer` records each fingerprint on its own `CreateIndependentInstance()` of the evaluation's provider (or the server's), never on a shared instance, and releases it afterwards. Its transactional write can therefore never join, or be rolled back with, another unit of work. With no provider that can make an independent instance, nothing is recorded.
  - Finding 77: the run gate waits at most `RECORDING_WAIT_MS` (5 s) for the awaited D55 recording. If the recording has not finished by then (for example because the caller's own open transaction holds the query's row), the gate decides from the row as the caller sees it. With no fingerprint there, it refuses with its own "cannot be verified" reason, and the recording finishes once the lock is released. Finding 78: the gate's recording is foreground. It takes no write slot, and a still-queued background recording of the same item is started at once, so the wait never includes time queued behind background recordings. The cap of four concurrent writes still applies to background recordings.
  - Finding 79: the run gate's recording wait is configurable through `LimitsConfigResolver` as `limits.Tuning.QueryApprovalRecordingWaitMs` in `mj.config.cjs` (code default 5000 ms, the value of the exported `RECORDING_WAIT_MS`). `GetQueryApprovalStateAsync` uses `options.RecordingWaitMs` when given, else the resolved limit; `@memberjunction/server`'s `limits` schema accepts the key, and CWP4 expects the configured wait.

- Updated dependencies [574531f]
- Updated dependencies [4a57159]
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
- Updated dependencies [f7ed930]
- Updated dependencies [b135829]
- Updated dependencies [3a1d657]
- Updated dependencies [7a2f253]
- Updated dependencies [66c73a9]
- Updated dependencies [a47d519]
- Updated dependencies [3d45d8d]
- Updated dependencies [c1bcf3e]
- Updated dependencies [27fb947]
- Updated dependencies [082de8a]
- Updated dependencies [c0a0ef2]
- Updated dependencies [ee1eeae]
- Updated dependencies [313d7a2]
- Updated dependencies [8b16556]
- Updated dependencies [4a27c7b]
- Updated dependencies [c638ac5]
- Updated dependencies [09041a8]
- Updated dependencies [09041a8]
- Updated dependencies [09041a8]
- Updated dependencies [0c36252]
- Updated dependencies [290aa17]
- Updated dependencies [a944b44]
- Updated dependencies [09041a8]
- Updated dependencies [bd20bab]
- Updated dependencies [09041a8]
- Updated dependencies [77de7d0]
- Updated dependencies [be86b49]
- Updated dependencies [f386d68]
- Updated dependencies [a8b1649]
- Updated dependencies [5f12dcd]
- Updated dependencies [b628e28]
- Updated dependencies [44fb6a6]
- Updated dependencies [71817de]
- Updated dependencies [45773bc]
- Updated dependencies [1ff8a97]
- Updated dependencies [497b754]
- Updated dependencies [619fbbd]
- Updated dependencies [005b4e6]
- Updated dependencies [20ae080]
- Updated dependencies [09041a8]
  - @memberjunction/core-entities@6.3.0-edge.3
  - @memberjunction/ai-core-plus@6.3.0-edge.3
  - @memberjunction/ai-engine-base@6.3.0-edge.3
  - @memberjunction/core-entities-server@6.3.0-edge.3
  - @memberjunction/ai-agents@6.3.0-edge.3
  - @memberjunction/ai-agent-harness@6.3.0-edge.3
  - @memberjunction/core@6.3.0-edge.3
  - @memberjunction/ai-openai@6.3.0-edge.3
  - @memberjunction/ai-anthropic@6.3.0-edge.3
  - @memberjunction/core-actions@6.3.0-edge.3
  - @memberjunction/server@6.3.0-edge.3
  - @memberjunction/ai-groq@6.3.0-edge.3
  - @memberjunction/ai-cerebras@6.3.0-edge.3
  - @memberjunction/ai-fireworks@6.3.0-edge.3
  - @memberjunction/ai-mistral@6.3.0-edge.3
  - @memberjunction/ai-ollama@6.3.0-edge.3
  - @memberjunction/codegen-lib@6.3.0-edge.3
  - @memberjunction/content-pipeline@6.3.0-edge.3
  - @memberjunction/actions-base@6.3.0-edge.3
  - @memberjunction/actions@6.3.0-edge.3
  - @memberjunction/generic-database-provider@6.3.0-edge.3
  - @memberjunction/ai-prompts@6.3.0-edge.3
  - @memberjunction/ai-vectors-pinecone@6.3.0-edge.3
  - @memberjunction/ai-vectors-qdrant@6.3.0-edge.3
  - @memberjunction/ai-vectors-sqlserver@6.3.0-edge.3
  - @memberjunction/ai-vectors-pgvector@6.3.0-edge.3
  - @memberjunction/ai-gemini@6.3.0-edge.3
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.3
  - @memberjunction/content-autotagging@6.3.0-edge.3
  - @memberjunction/search-engine@6.3.0-edge.3
  - @memberjunction/templates@6.3.0-edge.3
  - @memberjunction/testing-integration@6.3.0-edge.3
  - @memberjunction/react-linter@6.3.0-edge.3
  - @memberjunction/scheduling-engine@6.3.0-edge.3
  - @memberjunction/scheduling-actions@6.3.0-edge.3
  - @memberjunction/task-graph@6.3.0-edge.3
  - @memberjunction/integration-engine@6.3.0-edge.3
  - @memberjunction/ai-agent-manager@6.3.0-edge.3
  - @memberjunction/database-designer-actions@6.3.0-edge.3
  - @memberjunction/database-designer-core@6.3.0-edge.3
  - @memberjunction/ai-form-builder@6.3.0-edge.3
  - @memberjunction/feature-pipelines@6.3.0-edge.3
  - @memberjunction/feature-pipelines-engine@6.3.0-edge.3
  - @memberjunction/tag-engine-base@6.3.0-edge.3
  - @memberjunction/computer-use-engine@6.3.0-edge.3
  - @memberjunction/predictive-studio@6.3.0-edge.3
  - @memberjunction/ai-recommendations-rex@6.3.0-edge.3
  - @memberjunction/ai-bridge-livekit@6.3.0-edge.3
  - @memberjunction/ai-bridge-ringcentral@6.3.0-edge.3
  - @memberjunction/ai-bridge-teams@6.3.0-edge.3
  - @memberjunction/ai-bridge-twilio@6.3.0-edge.3
  - @memberjunction/ai-bridge-vonage@6.3.0-edge.3
  - @memberjunction/ai-bridge-server@6.3.0-edge.3
  - @memberjunction/remote-browser-server@6.3.0-edge.3
  - @memberjunction/ai-reranker@6.3.0-edge.3
  - @memberjunction/ai-segmentation@6.3.0-edge.3
  - @memberjunction/ai-vector-dupe@6.3.0-edge.3
  - @memberjunction/video-studio@6.3.0-edge.3
  - @memberjunction/actions-apollo@6.3.0-edge.3
  - @memberjunction/actions-bizapps-accounting@6.3.0-edge.3
  - @memberjunction/actions-bizapps-crm@6.3.0-edge.3
  - @memberjunction/actions-bizapps-formbuilders@6.3.0-edge.3
  - @memberjunction/actions-bizapps-lms@6.3.0-edge.3
  - @memberjunction/actions-bizapps-social@6.3.0-edge.3
  - @memberjunction/actions-content-autotag@6.3.0-edge.3
  - @memberjunction/actions-peopledatalabs@6.3.0-edge.3
  - @memberjunction/action-runtime-host@6.3.0-edge.3
  - @memberjunction/archiving-engine@6.3.0-edge.3
  - @memberjunction/communication-types@6.3.0-edge.3
  - @memberjunction/communication-engine@6.3.0-edge.3
  - @memberjunction/entity-communications-base@6.3.0-edge.3
  - @memberjunction/communication-ms-graph@6.3.0-edge.3
  - @memberjunction/communication-sendgrid@6.3.0-edge.3
  - @memberjunction/diagnostics-server@6.3.0-edge.3
  - @memberjunction/doc-utils@6.3.0-edge.3
  - @memberjunction/encryption@6.3.0-edge.3
  - @memberjunction/external-data-sources@6.3.0-edge.3
  - @memberjunction/external-data-source-databricks@6.3.0-edge.3
  - @memberjunction/external-data-source-mongodb@6.3.0-edge.3
  - @memberjunction/external-data-source-mysql@6.3.0-edge.3
  - @memberjunction/external-data-source-oracle@6.3.0-edge.3
  - @memberjunction/external-data-source-postgres@6.3.0-edge.3
  - @memberjunction/external-data-source-sqlserver@6.3.0-edge.3
  - @memberjunction/external-data-source-snowflake@6.3.0-edge.3
  - @memberjunction/integration-actions@6.3.0-edge.3
  - @memberjunction/queue@6.3.0-edge.3
  - @memberjunction/storage@6.3.0-edge.3
  - @memberjunction/messaging-adapters@6.3.0-edge.3
  - @memberjunction/excel-addin-server@6.3.0-edge.3
  - @memberjunction/record-cloning@6.3.0-edge.3
  - @memberjunction/record-comparison@6.3.0-edge.3
  - @memberjunction/record-set-processor@6.3.0-edge.3
  - @memberjunction/rubrics@6.3.0-edge.3
  - @memberjunction/scheduling-engine-base@6.3.0-edge.3
  - @memberjunction/testing-engine@6.3.0-edge.3
  - @memberjunction/web-search-engine@6.3.0-edge.3
  - @memberjunction/work-queue-engine@6.3.0-edge.3
  - @memberjunction/esignature@6.3.0-edge.3
  - @memberjunction/geo-core@6.3.0-edge.3
  - @memberjunction/remote-browser-selfhost@6.3.0-edge.3
  - @memberjunction/ai-vectors-memory@6.3.0-edge.3
  - @memberjunction/ai-vectors-memory-server@6.3.0-edge.3
  - @memberjunction/archiving-action@6.3.0-edge.3
  - @memberjunction/auth-providers@6.3.0-edge.3
  - @memberjunction/health@6.3.0-edge.3
  - @memberjunction/data-context-server@6.3.0-edge.3
  - @memberjunction/record-cloning-base@6.3.0-edge.3
  - @memberjunction/rubrics-base@6.3.0-edge.3
  - @memberjunction/server-extensions-core@6.3.0-edge.3
  - @memberjunction/work-queue-samples@6.3.0-edge.3
  - @memberjunction/work-queue-server@6.3.0-edge.3
  - @memberjunction/ai-assemblyai@6.3.0-edge.3
  - @memberjunction/ai-azure@6.3.0-edge.3
  - @memberjunction/ai-bedrock@6.3.0-edge.3
  - @memberjunction/ai-betty@6.3.0-edge.3
  - @memberjunction/ai-betty-bot@6.3.0-edge.3
  - @memberjunction/ai-blackforestlabs@6.3.0-edge.3
  - @memberjunction/ai-provider-bundle@6.3.0-edge.3
  - @memberjunction/ai-cloudflare@6.3.0-edge.3
  - @memberjunction/ai-cohere@6.3.0-edge.3
  - @memberjunction/ai-deepinfra@6.3.0-edge.3
  - @memberjunction/ai-elevenlabs@6.3.0-edge.3
  - @memberjunction/ai-heygen@6.3.0-edge.3
  - @memberjunction/ai-huggingface@6.3.0-edge.3
  - @memberjunction/ai-inception@6.3.0-edge.3
  - @memberjunction/ai-inworld@6.3.0-edge.3
  - @memberjunction/ai-lmstudio@6.3.0-edge.3
  - @memberjunction/ai-llamacpp@6.3.0-edge.3
  - @memberjunction/ai-local-embeddings@6.3.0-edge.3
  - @memberjunction/ai-minimax@6.3.0-edge.3
  - @memberjunction/ai-openrouter@6.3.0-edge.3
  - @memberjunction/ai-siliconflow@6.3.0-edge.3
  - @memberjunction/ai-systemone@6.3.0-edge.3
  - @memberjunction/ai-vertex@6.3.0-edge.3
  - @memberjunction/ai-zhipu@6.3.0-edge.3
  - @memberjunction/ai-xai@6.3.0-edge.3
  - @memberjunction/diagnostics@6.3.0-edge.3
  - @memberjunction/esignature-docusign@6.3.0-edge.3
  - @memberjunction/esignature-dropboxsign@6.3.0-edge.3
  - @memberjunction/esignature-pandadoc@6.3.0-edge.3
  - @memberjunction/dynamic-packages@6.3.0-edge.3

## 6.3.0-edge.2

### Minor Changes

- 3c70bf7: Add AssemblyAI's current voice stack as a realtime model. `AssemblyAIVoiceRealtime` runs STT 3.7 Realtime Agent, an LLM Gateway model and TTS-1 as one voice agent inside MJAPI, and replaces the Voice Agent API that AssemblyAI retires on February 1, 2027 (`AssemblyAIRealtime`, unchanged here). Set `AI_VENDOR_API_KEY__AssemblyAIVoiceRealtime` to use it. MJAPI's realtime proxy can now connect a browser to an upstream that runs inside the process (`RealtimeProxyIssueParams.OpenInProcess`), so such a driver needs no host of its own and the prompt, tools and key stay on the server.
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

- d7a630c: MJ Docs feed the semantic graph as they are saved, and what the graph shows from a document follows the document's own permissions (minor: adds `MJ: Graph Concepts.Origin` and seeds a content source, graph and edge types).
  - **Artifact indexing.** `ArtifactGraphIndexer` (started by `ContentPipelineStartup`) pushes the latest version of each artifact into every push-only Content Source whose `Configuration.Artifacts.ArtifactTypes` names its type: one Content Item per artifact, debounced per artifact, linked to the `MJ: Artifacts` record. A deleted or emptied artifact is taken out of the index. Seeded: content source "MJ Docs" (Markdown Document artifacts, deterministic concept synthesis, so no LLM key is required) feeding a new Knowledge graph, "Library Knowledge".
  - **Text ingest.** `ContentUploadIngestor.IngestText` / `RemoveText` index text that belongs to an entity record without an `MJ: Files` row, at a `record://<entity>/<id>` URL; unchanged text keeps the item (updating its name and description if the record was renamed) and changed text replaces it. `Remove` accepts these items as well as `upload://` ones.
  - **Links and relatedness.** `[[Name]]` in a document becomes a `LinksTo` `MJ: Record Links` row to the artifact of that name (reconciled on every save), projected by the graph's Record Link edge provider. Names are matched case-insensitively and resolved as the document's owner, so a link only points at an artifact its author can open. Deleting an artifact deletes the links to and from it. New `SharedConceptEdgeProvider` relates two records that were sources of the same concept (`SharesConceptWith`), derived on read as the viewer, from `Approved` evidence in the requested graph (plus `Proposed` when the request asks for it, through the new `GraphEdgeRequest.IncludeProposed`). New edge types `LinksTo` and `SharesConceptWith`.
  - **Retraction.** Deleting a content item or chunk now retracts the `Inferred` edges the Graph stage wrote for it (inside a new pipeline retraction scope that `MJGraphEdgeEntityServer` honours for `Inferred` edges only), and deletes a synthesized concept left with no source unless it is `Approved` in a Canon graph, has children or carries a `Declared` edge.
  - **Provenance.** `MJ: Graph Concepts` gains `Origin` (`Declared` | `Inferred`; existing concepts with `SourcedFrom` edges are backfilled `Inferred`). The Graph stage marks what it creates `Inferred`, and the provenance policy hides an `Inferred` concept with no source left instead of treating it as authored. A concept whose sources the viewer can read only in part is redacted.
  - New deterministic integration test IT185 (`docs-semantic-graph`) proves the path against a live database, including that a document's items and chunks are visible exactly when `ArtifactPermissionEngine` lets the viewer read the document.

- 2122c07: Add code-only `BaseRemotableOperation` contracts and server implementations (`Limits.GetDiagnostics`, `Limits.ResumePausedRun`, `Limits.PauseRun`), wire the `AdminLimitsResourceComponent` execution-limits governance dashboard into Explorer's Admin application navigation, add end-to-end 5,000-node workflow and 2,000-turn agent-channel plus synthetic runaway tests, and document the 5-tier limits configuration architecture and sweep inventory.
- 29f6a8b: Epic 4a Slice 1: add nullable self-referencing `Conversation.ParentID` hierarchy column with dual-dialect SQL Server and PostgreSQL migrations, regenerated ORM/GraphQL/form schemas, and strict server-side owner-only conversation sharing with structural `ParentID` read isolation.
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

- 49a5866: Workflows gain waiting steps, a pluggable Human-step provider, durable retries, and lose the 50-step cap (minor: migrations `V202611181900__v6.3.x__TaskGraph_Waiting_Steps` and `V202611182100__v6.3.x__TaskGraph_Durable_Retry`).
  - **External steps run.** A step reached by the dispatcher waits until something completes it through the new `TaskGraph.CompleteWaitingStep` operation (or `TaskGraphWaitingSteps.CompleteWaitingStep` in-process), by task ID or by `correlationKey`. The signal's payload is merged into the workflow payload; a signal that arrives early is held and applied when the step is reached; `expiresInHours` fails the step when nothing arrives. New column `Task.CorrelationKey`.
  - **Wait steps.** `{ until }` (timestamp or `payload.<path>`) or `{ durationSeconds }`, durable on `Task.DueAt` and judged on the database clock.
  - **Human-step providers.** A Human step may name `provider`; any package can register `@RegisterClass(BaseHumanTaskProvider, '<key>')`, raise the ask in its own system, and complete the step through the same completion path. Omitted or `AgentRequest` keeps the built-in inbox. Unregistered providers are refused at submit.
  - Drawn workflows (`AIAgentStep`) accept `External` and `Wait` steps, and Save-as-Workflow now keeps Human, External and Wait steps instead of dropping them. The flow editor's palette offers Person, External Signal and Wait steps with fields for their settings, and the task-graph canvas renders Wait steps.
  - A waiting step records its output taint like any runner: a Wait passes on its input taint, a signal that carries a payload taints what follows (it is outside content), and a provider's completion never clears taint.
  - The 50-node cap now applies only to model-authored graphs (`MAX_TASKS_PER_AGENT_GRAPH`); code-built and drawn graphs are bounded by a 10,000-node blast-radius ceiling.
  - Record-change triggers follow the workflow's status: bindings are `Active` only while the workflow is, and a removed trigger's binding is disabled. Two triggers on one entity and scope with different filters are reported instead of one silently overwriting the other.
  - **Retries are durable.** A step with `policy.retryCount` that fails goes back to `Pending` with `Task.AttemptCount` and `Task.NextAttemptAt` (database clock) instead of being retried by sleeping inside the claim, so a retry survives a restart and runs on any instance. Action steps retry only when their action is idempotent (unchanged), Prompt and Decision steps now retry, Agent steps never do. Viewers receive a `ClaimChanged` frame with `ClaimEvent: 'retry-scheduled'`. `TaskGraph.RetryTask` resets the count.

### Patch Changes

- 4d51997: Add personal and shared AI Agent instances via multi-level prototype inheritance (`AIAgent.BaseAgentID`, `MaxDepth = 5`), `InstantiationMode` (`None | Optional | Required`), `AdditionalInstructions`, exclusive `IsPrimaryInstance` sibling sync, 2x2 RBAC with SQL Row-Level Security (`UserAccessibleAIAgents`), ancestor policy/limit ceiling intersection, unified text + Realtime voice personas with audience-aware tone framing, `Manage My Agent Instance` action, `LocalJsonCommunicationProvider` for local JSON-backed Email & Calendar testing, Frecency + FK-style Smart `@Mention` autocomplete, per-user Default Chat Agent (`chat.defaultAgentId`), and the unified **My Agents** Explorer application (`Overview`, `Agents`, `Agent Channels`).
- 4fe5106: Gate `MJ: Graph Concepts` approval, deprecation, governed-field edits, and protected deletes behind the `Graph: Approve Edges` authorization, matching `MJ: Graph Edges`:
  - `MJGraphConceptEntityServer` requires `Graph: Approve Edges` when creating an `Approved` or `Deprecated` concept, transitioning into or out of `Approved` or `Deprecated`, modifying governed fields on an `Approved` or `Deprecated` concept, or deleting a concept that is not `Draft` or `Proposed`. Brand-new policy-approved concept creates from the Content Pipeline `Graph` stage are allowed inside `GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION`, while edits to existing governed concepts remain refused.
  - `ResolverBase` forces `MustLoadTruthFromDatabase` on `mj: graph concepts` so stored `Status` and `Dirty` governed columns always evaluate against the database row.
  - `EntityGraphOverlayStore.UpsertConcept` preserves existing `Approved` and `Deprecated` concepts without overwriting them and scopes saves to `MJ: Graph Concepts` under `GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION`.
  - `GraphViewComponent` (`CanApproveNodes`, default `false`) and `SemanticGraphExplorerComponent` hide and block the "Approve into Canon" action unless the caller holds `Graph: Approve Edges` (tested via `CanUserApproveGraph`).
  - Integration test bundle `graph-runtime` (`IT167`) extends `GR3` and adds `GR7` (mutation tier) to verify concept approval, edit, deprecation, delete, and Content Pipeline preservation end to end.

- 0507590: Add Azure Service Bus WorkQueue transport (`@memberjunction/work-queue-azure`), `@memberjunction/work-queue-engine/azure` driver factory and SQL filter manifest enricher, `ServiceBusMessagePump`, `@memberjunction/work-queue-azure/functions` Azure Functions serverless adapter, full Azure samples suite, and opt-in live-cloud integration tests.
- 8626f1c: Add Google Cloud Pub/Sub WorkQueue transport (`@memberjunction/work-queue-gcp`), `@memberjunction/work-queue-engine/gcp` driver factory and Pub/Sub filter manifest enricher, `PubSubMessagePump`, `@memberjunction/work-queue-gcp/cloudrun` Cloud Run HTTP Push adapter, full GCP samples suite, and opt-in live-cloud integration tests.
- 87f0917: PostgreSQL on managed hosts: one TLS setting for every client, token logins, and one API pool instead of two.
  - **TLS.** MJAPI's pools, the PostgreSQL provider, CodeGen, `mj migrate` (and its connection check), MetadataSync and the pgvector provider all take TLS from one resolver, `BuildPgSslConfig`. It reads `PG_SSL_MODE` (`disable` | `require` | `verify-ca` | `verify-full`), `PG_SSL_CA_FILE` and `PG_SSL_SERVERNAME`; MJAPI also reads `databaseSettings.postgres.ssl` in `mj.config.cjs`. **Behavior change:** with no setting, a host on this machine or a bare service name (`localhost`, `postgres`, `db`) uses plain TCP and any other host uses `verify-full`. Before, MJAPI's own pools never used TLS and CodeGen never did; a remote server without TLS now needs `PG_SSL_MODE=disable`. `PG_VECTOR_SSL=true` now verifies the server certificate (it used to skip the check); `PG_SSL_MODE=require` restores the old behavior.
  - **Token logins.** `PG_AUTH_MODE` (or `databaseSettings.postgres.authMode`) selects a `BasePgCredentialProvider` registered under that key, which supplies a token for each new connection. Two ship with the provider: `azure-entra` (Microsoft Entra ID via `DefaultAzureCredential`, for Azure Database for PostgreSQL and Azure HorizonDB) and `aws-rds-iam` (RDS/Aurora IAM tokens). Their SDKs, `@azure/identity` and `@aws-sdk/rds-signer`, are optional peer dependencies loaded only in that mode. Token modes require a verified TLS connection. `PGConnectionConfig.PasswordSource` carries the callback.
  - **Connections.** MJAPI and MetadataSync configure the PostgreSQL provider on the pool they already opened (`ConfigWithSharedPool`) instead of letting it open a second one, which removes up to `connectionPool.max` connections per MJAPI. At startup MJAPI warns when its pools could open more than 80% of the server's usable `max_connections`; `connectionPool.expectedInstances` multiplies the estimate for a fleet.
  - **Read replicas.** `PG_READ_REPLICA_HOST` / `PG_READ_REPLICA_PORT` (or `databaseSettings.postgres.readReplica`) points the ad-hoc read-only pool (caller-supplied SQL, reports, agents) at a replica; `PG_READ_REPLICA_POOLS=all-read-only` moves the application read-only pool too. Both keep the read-only login. Unset, nothing changes.
  - `mj migrate`'s connection check explains a PostgreSQL certificate it cannot verify (point `PG_SSL_CA_FILE` at the CA) and a server that only accepts TLS.
  - **User search** on PostgreSQL matches case-insensitively (`ILIKE`), as SQL Server does under its default collation. Before, searching "acme" did not find "Acme Corp" on PostgreSQL.

- 3651ef2: Make `ScopeDimensionResolver` pluggable via `ClassFactory` (`ScopeDimensionResolverBase`, `SCOPE_DIMENSION_RESOLVER_KEY`, `GetScopeDimensionResolver`) and route `SearchEngine.dimensionResolver` through it, matching `SearchScopePermissionResolver`.
- 6946765: `server-bootstrap-lite` declares `@memberjunction/integration-engine`, which its regenerated class manifest now imports for `MemberJunctionConnector` (#6502). Without it the lite build failed with `TS2307: Cannot find module '@memberjunction/integration-engine'`. Both server class-registration manifests are regenerated to include the connector.
- Updated dependencies [ea470d1]
- Updated dependencies [e6572e6]
- Updated dependencies [4d51997]
- Updated dependencies [c6b3913]
- Updated dependencies [f41ea95]
- Updated dependencies [0360f3f]
- Updated dependencies [009442c]
- Updated dependencies [30a813e]
- Updated dependencies [3c70bf7]
- Updated dependencies [2f41586]
- Updated dependencies [061fa06]
- Updated dependencies [03e803d]
- Updated dependencies [30460b0]
- Updated dependencies [4fe5106]
- Updated dependencies [765e17f]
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
- Updated dependencies [0507590]
- Updated dependencies [8626f1c]
- Updated dependencies [29f6a8b]
- Updated dependencies [17406fc]
- Updated dependencies [c799eea]
- Updated dependencies [a1ed57b]
- Updated dependencies [4c44c40]
- Updated dependencies [d6c032f]
- Updated dependencies [7df9dfd]
- Updated dependencies [4feb8ad]
- Updated dependencies [0b32bd4]
- Updated dependencies [d7a630c]
- Updated dependencies [31f66b3]
- Updated dependencies [175fed8]
- Updated dependencies [f3e942f]
- Updated dependencies [59afb5f]
- Updated dependencies [b428089]
- Updated dependencies [1d4a3f0]
- Updated dependencies [3b2cd33]
- Updated dependencies [9499d4b]
- Updated dependencies [87f0917]
- Updated dependencies [8369c1c]
- Updated dependencies [d635ec5]
- Updated dependencies [5f514f2]
- Updated dependencies [0ad5413]
- Updated dependencies [1684bef]
- Updated dependencies [18a02db]
- Updated dependencies [3d5adab]
- Updated dependencies [d74bfbb]
- Updated dependencies [3651ef2]
- Updated dependencies [5331ce5]
- Updated dependencies [9471265]
- Updated dependencies [d529e66]
- Updated dependencies [6757289]
- Updated dependencies [942e220]
- Updated dependencies [62f6560]
- Updated dependencies [346795c]
- Updated dependencies [6d26f4f]
- Updated dependencies [ab4dbe5]
- Updated dependencies [df4eea4]
- Updated dependencies [a5dbc84]
- Updated dependencies [c63e493]
- Updated dependencies [d498eb9]
- Updated dependencies [447f7fa]
- Updated dependencies [f7d0f48]
- Updated dependencies [43a0897]
- Updated dependencies [96bf010]
- Updated dependencies [b7ee801]
- Updated dependencies [93dbc99]
- Updated dependencies [193d979]
- Updated dependencies [49a5866]
- Updated dependencies [6cd3f38]
- Updated dependencies [be7f58e]
- Updated dependencies [9fa004a]
- Updated dependencies [9920c0b]
  - @memberjunction/core-actions@6.3.0-edge.2
  - @memberjunction/ai-agent-harness@6.3.0-edge.2
  - @memberjunction/ai-agents@6.3.0-edge.2
  - @memberjunction/ai-core-plus@6.3.0-edge.2
  - @memberjunction/ai-engine-base@6.3.0-edge.2
  - @memberjunction/communication-engine@6.3.0-edge.2
  - @memberjunction/core-entities@6.3.0-edge.2
  - @memberjunction/core-entities-server@6.3.0-edge.2
  - @memberjunction/server@6.3.0-edge.2
  - @memberjunction/core@6.3.0-edge.2
  - @memberjunction/scheduling-engine@6.3.0-edge.2
  - @memberjunction/archiving-engine@6.3.0-edge.2
  - @memberjunction/ai-assemblyai@6.3.0-edge.2
  - @memberjunction/ai-openai@6.3.0-edge.2
  - @memberjunction/ai-provider-bundle@6.3.0-edge.2
  - @memberjunction/messaging-adapters@6.3.0-edge.2
  - @memberjunction/content-pipeline@6.3.0-edge.2
  - @memberjunction/codegen-lib@6.3.0-edge.2
  - @memberjunction/communication-types@6.3.0-edge.2
  - @memberjunction/communication-sendgrid@6.3.0-edge.2
  - @memberjunction/entity-communications-base@6.3.0-edge.2
  - @memberjunction/task-graph@6.3.0-edge.2
  - @memberjunction/ai-bridge-server@6.3.0-edge.2
  - @memberjunction/ai-agent-manager@6.3.0-edge.2
  - @memberjunction/work-queue-engine@6.3.0-edge.2
  - @memberjunction/work-queue-samples@6.3.0-edge.2
  - @memberjunction/actions@6.3.0-edge.2
  - @memberjunction/generic-database-provider@6.3.0-edge.2
  - @memberjunction/testing-engine@6.3.0-edge.2
  - @memberjunction/integration-engine@6.3.0-edge.2
  - @memberjunction/react-linter@6.3.0-edge.2
  - @memberjunction/testing-integration@6.3.0-edge.2
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.2
  - @memberjunction/ai-vectors-pgvector@6.3.0-edge.2
  - @memberjunction/ai-prompts@6.3.0-edge.2
  - @memberjunction/ai-vector-dupe@6.3.0-edge.2
  - @memberjunction/communication-ms-graph@6.3.0-edge.2
  - @memberjunction/ai-segmentation@6.3.0-edge.2
  - @memberjunction/search-engine@6.3.0-edge.2
  - @memberjunction/feature-pipelines@6.3.0-edge.2
  - @memberjunction/predictive-studio@6.3.0-edge.2
  - @memberjunction/record-set-processor@6.3.0-edge.2
  - @memberjunction/computer-use-engine@6.3.0-edge.2
  - @memberjunction/esignature@6.3.0-edge.2
  - @memberjunction/actions-base@6.3.0-edge.2
  - @memberjunction/video-studio@6.3.0-edge.2
  - @memberjunction/actions-content-autotag@6.3.0-edge.2
  - @memberjunction/database-designer-core@6.3.0-edge.2
  - @memberjunction/ai-form-builder@6.3.0-edge.2
  - @memberjunction/action-runtime-host@6.3.0-edge.2
  - @memberjunction/feature-pipelines-engine@6.3.0-edge.2
  - @memberjunction/ai-reranker@6.3.0-edge.2
  - @memberjunction/content-autotagging@6.3.0-edge.2
  - @memberjunction/rubrics@6.3.0-edge.2
  - @memberjunction/templates@6.3.0-edge.2
  - @memberjunction/ai-vectors-pinecone@6.3.0-edge.2
  - @memberjunction/queue@6.3.0-edge.2
  - @memberjunction/database-designer-actions@6.3.0-edge.2
  - @memberjunction/tag-engine-base@6.3.0-edge.2
  - @memberjunction/ai-recommendations-rex@6.3.0-edge.2
  - @memberjunction/ai-bridge-livekit@6.3.0-edge.2
  - @memberjunction/ai-bridge-ringcentral@6.3.0-edge.2
  - @memberjunction/ai-bridge-teams@6.3.0-edge.2
  - @memberjunction/ai-bridge-twilio@6.3.0-edge.2
  - @memberjunction/ai-bridge-vonage@6.3.0-edge.2
  - @memberjunction/remote-browser-server@6.3.0-edge.2
  - @memberjunction/actions-apollo@6.3.0-edge.2
  - @memberjunction/actions-bizapps-accounting@6.3.0-edge.2
  - @memberjunction/actions-bizapps-crm@6.3.0-edge.2
  - @memberjunction/actions-bizapps-formbuilders@6.3.0-edge.2
  - @memberjunction/actions-bizapps-lms@6.3.0-edge.2
  - @memberjunction/actions-bizapps-social@6.3.0-edge.2
  - @memberjunction/actions-peopledatalabs@6.3.0-edge.2
  - @memberjunction/diagnostics-server@6.3.0-edge.2
  - @memberjunction/doc-utils@6.3.0-edge.2
  - @memberjunction/encryption@6.3.0-edge.2
  - @memberjunction/external-data-sources@6.3.0-edge.2
  - @memberjunction/external-data-source-databricks@6.3.0-edge.2
  - @memberjunction/external-data-source-mongodb@6.3.0-edge.2
  - @memberjunction/external-data-source-mysql@6.3.0-edge.2
  - @memberjunction/external-data-source-oracle@6.3.0-edge.2
  - @memberjunction/external-data-source-postgres@6.3.0-edge.2
  - @memberjunction/external-data-source-sqlserver@6.3.0-edge.2
  - @memberjunction/external-data-source-snowflake@6.3.0-edge.2
  - @memberjunction/integration-actions@6.3.0-edge.2
  - @memberjunction/storage@6.3.0-edge.2
  - @memberjunction/excel-addin-server@6.3.0-edge.2
  - @memberjunction/record-cloning@6.3.0-edge.2
  - @memberjunction/record-comparison@6.3.0-edge.2
  - @memberjunction/scheduling-actions@6.3.0-edge.2
  - @memberjunction/scheduling-engine-base@6.3.0-edge.2
  - @memberjunction/web-search-engine@6.3.0-edge.2
  - @memberjunction/geo-core@6.3.0-edge.2
  - @memberjunction/remote-browser-selfhost@6.3.0-edge.2
  - @memberjunction/ai-vectors-memory@6.3.0-edge.2
  - @memberjunction/ai-vectors-memory-server@6.3.0-edge.2
  - @memberjunction/ai-vectors-qdrant@6.3.0-edge.2
  - @memberjunction/ai-vectors-sqlserver@6.3.0-edge.2
  - @memberjunction/archiving-action@6.3.0-edge.2
  - @memberjunction/auth-providers@6.3.0-edge.2
  - @memberjunction/health@6.3.0-edge.2
  - @memberjunction/data-context-server@6.3.0-edge.2
  - @memberjunction/record-cloning-base@6.3.0-edge.2
  - @memberjunction/rubrics-base@6.3.0-edge.2
  - @memberjunction/server-extensions-core@6.3.0-edge.2
  - @memberjunction/work-queue-server@6.3.0-edge.2
  - @memberjunction/ai-anthropic@6.3.0-edge.2
  - @memberjunction/ai-azure@6.3.0-edge.2
  - @memberjunction/ai-bedrock@6.3.0-edge.2
  - @memberjunction/ai-betty@6.3.0-edge.2
  - @memberjunction/ai-betty-bot@6.3.0-edge.2
  - @memberjunction/ai-blackforestlabs@6.3.0-edge.2
  - @memberjunction/ai-cerebras@6.3.0-edge.2
  - @memberjunction/ai-cloudflare@6.3.0-edge.2
  - @memberjunction/ai-cohere@6.3.0-edge.2
  - @memberjunction/ai-deepinfra@6.3.0-edge.2
  - @memberjunction/ai-elevenlabs@6.3.0-edge.2
  - @memberjunction/ai-fireworks@6.3.0-edge.2
  - @memberjunction/ai-gemini@6.3.0-edge.2
  - @memberjunction/ai-groq@6.3.0-edge.2
  - @memberjunction/ai-heygen@6.3.0-edge.2
  - @memberjunction/ai-huggingface@6.3.0-edge.2
  - @memberjunction/ai-inception@6.3.0-edge.2
  - @memberjunction/ai-inworld@6.3.0-edge.2
  - @memberjunction/ai-lmstudio@6.3.0-edge.2
  - @memberjunction/ai-llamacpp@6.3.0-edge.2
  - @memberjunction/ai-local-embeddings@6.3.0-edge.2
  - @memberjunction/ai-minimax@6.3.0-edge.2
  - @memberjunction/ai-mistral@6.3.0-edge.2
  - @memberjunction/ai-ollama@6.3.0-edge.2
  - @memberjunction/ai-openrouter@6.3.0-edge.2
  - @memberjunction/ai-siliconflow@6.3.0-edge.2
  - @memberjunction/ai-systemone@6.3.0-edge.2
  - @memberjunction/ai-vertex@6.3.0-edge.2
  - @memberjunction/ai-zhipu@6.3.0-edge.2
  - @memberjunction/ai-xai@6.3.0-edge.2
  - @memberjunction/diagnostics@6.3.0-edge.2
  - @memberjunction/esignature-docusign@6.3.0-edge.2
  - @memberjunction/esignature-dropboxsign@6.3.0-edge.2
  - @memberjunction/esignature-pandadoc@6.3.0-edge.2
  - @memberjunction/dynamic-packages@6.3.0-edge.2

## 6.3.0-edge.1

### Minor Changes

- 13a71da: Actions, scheduling, notifications and work-queue fixes (minor because HubSpot and LearnWorlds actions gain a `CompanyIntegrationID` param in metadata).
  - Business Central posts to the connection's `ExternalSystemID` only, reads its Credential through `CredentialEngine`, and takes `AuthorityHost` from the Credential within an Entra ID allow list. A connection that kept its company only on the Credential must now set `ExternalSystemID`. QuickBooks `GetGLEntries` filters by `DocumentNumber`.
  - Dropbox `ListObjects` returns every page and `SearchFiles` pages with a real cursor (`FileSearchOptions.pageToken`); Apollo retries a 429 with `Retry-After` up to 120 s.
  - MS Graph `ForwardMessage` reads the mailbox from `ContextData.Email`; received messages carry `Direction` and `BCCRecipients`.
  - Notification email/SMS go through `NOTIFICATION_EMAIL_PROVIDER` / `NOTIFICATION_SMS_PROVIDER` or `notifications.emailProvider` / `smsProvider` in `mj.config.cjs`; malformed `SecondaryScopes` rows are skipped and refused at save; uncached recipients get their roles read.
  - Engine-made action outcomes record `INPUT_VALIDATION_FAILED`, `PREVENTED_BY_FILTER`, `TIMEOUT` or `ABORTED`; Twitter delete checks ownership; Twitter and Instagram schedule actions return `NOT_SUPPORTED`; CRM, FormBuilders and LMS resolve their connection through `ResolveCompanyIntegration`.
  - The scheduler reloads jobs written without a cache event; scheduled actions receive `Context.ScheduledJobRunID` and `Context.Heartbeat`; Feature Pipelines refuse lookup settings on a non-FK target. The Record Set Processing guide now uses the PascalCase option names (`Source`, `Processor`, `ContextUser`, `BatchSize`, `MaxConcurrency`, `TriggeredBy`, `DryRun`, `Scope`).
  - `mj queue work` mints a provider per delivery above `--concurrency 1` and sweeps/reconciles when long-running; new `mj queue sweep`; SQS dead-letter copies carry `mj_source_message_id`.
  - Workflow breakpoints can be remembered per user and workflow: steps carry a stable `Configuration.stepId`, `taskGraphDebug.breakpointStepIDs` seeds them on a Debug run, and the debugger's step menu offers Remember / Stop Remembering where the host stores them (the AI test harness does).

- 44b885a: Harden governed artifacts, live collaboration, public guest sharing, and agent artifact tools (`NW-1` through `NW-6` plus adversarial security & correctness fixes):
  - **Server & Database Read/Write Security**: Register `PostRunView`-protected artifact, collection, and anchored conversation entities at module load (`MJCoreEntitiesServer`, `MJServer`) and in `agent-data-policy-guard`; fail closed on non-system SQL `Aggregates` and smart-cache/differential/fast-path bypasses in `MJCore` (`ProviderBase`) & `GenericDatabaseProvider`; harden `MJCollectionEntityServer` reparenting (`CanDelete` + `oldParentId`/`newParentId` `CanEdit`), collection ancestry cascading, grantee self-delete ("Leave shared item"), owner-scoped `ListArtifactGuestShareLinks` query (with `artifact:read` API key scope enforcement), and `RealtimeClientSessionResolver` `AuthorizeSessionAccess` magic-link IDOR enforcement.
  - **Public Guest Sharing & Viewer Sandboxing (`NW-1`)**: Add `MJArtifactGuestShareLink` migration (`V202611161958`) binding Frozen `ArtifactVersion` records to native anonymous `resource-share` `MagicLinkInvite` records (`MagicLinkService`, `POST /magic-link/redeem`, RS256 JWKS `#token=` + `ResolveGuestArtifactSnapshot`, with dormant `PublicLink` marked `@deprecated` via metadata), fail-closed HMAC frozen snapshot verification (`SnapshotVerified === true` required for `.pptx` export), `ComponentArtifactViewerPlugin` server + client fail-closed gates in `GuestSnapshotMode`, dual-field `EmbeddedArtifacts` inspection/scrubbing, nonce-scoped `PrintHtmlInSandboxedIframe` (`allow-modals allow-scripts` without `allow-same-origin`), raster image/whiteboard sandboxed print, URL scheme validation in `LibraryRemoteDrivePane`, and `[GuestSnapshotMode]` offline viewer isolation across Docs, Slides, and Sheets.
  - **Agent Artifact Tools (`create_artifact` `InitialOperations` & `NW-3`–`NW-6`)**: Forward and atomically execute `initialOperations` / `InitialOperations` in `ArtifactToolManager.handleCreateArtifactTool` (both persisted and in-memory modes); enforce `ValidateEmbeddedArtifactAccess` when accepting document suggestions; wire production `RegisterServerArtifactFileBytesLoader` / `RegisterClientArtifactFileBytesLoader` and preserve `File`-mode `.xlsx` configuration metadata across suggestion/comment edits; enforce most-restrictive `ProtectedRanges` evaluation; and fix `NW-3` suggestion anchors/tabs and `NW-6` viewer initialization races (`ViewMode`, `NavigationAnchor`, Whiteboard selection/navigation).
  - **CI, Standards, Documentation & Test Coverage**: Resolve all `check:guards`, `check:standards`, `check:dynamic-replace`, `check:codegen-tail`, `check:esm`, and `mj sync validate` checks; sync Docs/Slides/Sheets tool counts (`26 / 29 / 47`); and expand unit, HappyDOM, and live integration (`IT170`, `IT171`) coverage.

- acd082e: Add collaborative MJ Documents, MJ Presentations (16:9 structured Slide Decks), MJ Spreadsheets (formulas, `=MJ.QUERY()` live governed tables, range charts, and round-trip `.xlsx` / `.csv` import & export), inline OLE Whiteboard editing, the Excel Office Add-in (`@memberjunction/excel-addin` + `@memberjunction/excel-addin-server`), and the unified **Library** application (`LibraryResource` + `<mj-library-workspace>`):
  - **Real-time Collaboration & Governance (`@memberjunction/core-entities`, `@memberjunction/server`, `@memberjunction/ai-agents`)**: Yjs CRDT collaboration rooms over WebSocket (`ArtifactCollaborationServer`), viewer-scoped permission delegation (`ArtifactPermissionEngine` across ownership, host-entity delegates, direct grants, and cascaded collection grants), governed document blocks (`EntityView`, `SavedQuery`, `DashboardPart`, `Artifact`, `InteractiveComponent`), `SlideDeckEngine`, and `SpreadsheetEngine`.
  - **Collaborative Artifact Viewers (`@memberjunction/ng-artifacts`, `@memberjunction/ng-conversations`)**: Rich Markdown document editor with Suggesting mode and word-level tracked changes, `.docx` / `.pptx` / `.xlsx` import and export services, interactive 16:9 Slide Deck studio and presenter view, collaborative Spreadsheet studio, and explicit Save/Commit inline Whiteboard canvas editing.
  - **Dedicated `Library` Application & Explorer Routing (`@memberjunction/ng-conversations`, `@memberjunction/ng-base-application`, `@memberjunction/ng-shared`, `@memberjunction/ng-explorer-core`)**: Ships a dedicated header-pinned `Library` application (`DefaultForNewUser: true`) alongside an untouched `File Browser`, preserves `Collections` and user-scoped `Agent Activity` (with an authorized `All Users` scope toggle and `Tasks` -> `Agent Activity` nav migration via `MOVED_NAV_ITEMS`) in `Chat`, removes arbitrary row caps on shared items, queries exact per-artifact latest versions, bounds remote Connected Drive text previews to 100 KB, and adds version-aware + overwrite-safe Connected Drive exports.

  **Upgrade & Environment Notes:**
  - **Required Server HMAC Secrets**: Configure dedicated `>= 32`-character secrets on `MJAPI` for collaboration WebSocket tickets (`MJ_ARTIFACT_COLLAB_HMAC_SECRET`, e.g. `openssl rand -hex 32`) and frozen live-block snapshots (`MJ_FROZEN_BLOCK_HMAC_SECRET`, e.g. `openssl rand -hex 32`). Both endpoints fail closed if their secret is unset or shorter than 32 characters; `MJServer` logs a startup warning when either secret is missing, and collaborative viewers display a live-sync unavailable notice while remaining safely read-only.
  - **Reverse-Proxy WebSocket URLs & Multi-Node Routing (`MJAPI_PUBLIC_URL`)**: `DocumentCollaborationService` derives the Yjs WebSocket endpoint directly from the browser's configured GraphQL URL unless `MJAPI_PUBLIC_URL` (`publicUrl`) is explicitly set on `MJAPI`, preventing `ws://localhost:4000` fallbacks behind reverse proxies. Multi-node `MJAPI` clusters should configure sticky WebSocket routing unless a distributed `ITicketReplayStore` is registered via `SetTicketReplayStore`.
  - **Existing Users & `Library` App Visibility**: New users receive the `Library` application automatically via `DefaultForNewUser: true`. Existing users who already customized their `MJ: User Applications` rows retain their existing app selections; they can enable `Library` in the Explorer App Switcher / Settings, or administrators can provision `UserApplication` rows (`ApplicationID = 'DB6B9D62-CB8E-417D-8A04-4CBC5F65CD9A'`) for pre-existing active users as a one-time post-upgrade step.
  - **Deployment / Rolling-Upgrade Note (`@memberjunction/server` + `@memberjunction/ng-artifacts`)**: `MJAPI` (`@memberjunction/server`) and `MJExplorer` (`@memberjunction/ng-artifacts`) require an **all-at-once coordinated deployment** rather than a mixed-version rolling upgrade. The collaboration protocol introduces incremental CRDT delta payloads on `version-saved` (`prevStateVectorB64` / `savedSnapshotB64`), the JSON `PayloadBase64` WebSocket relay envelope, and the `CollaborationTicketResult.ErrorCode` GraphQL field, which must be deployed together across server and web client bundles.

  Application metadata (`metadata/applications`), authorization metadata (`metadata/authorizations`, `metadata/authorization-roles`), entity metadata (`metadata/entities`), and artifact type metadata (`metadata/artifact-types`) change, so the release requires a consolidated metadata sync migration.

- 8c2b0d0: Content pipeline: the website crawler's Discover gains sitemap seeding, walks in parts and page rendering, and Extract can read pages through a renderer.

  `AutotagWebsite.Discover` now runs `WebsiteCrawl`: breadth-first over in-scope links (same root URL, pattern, `MaxDepth` and sibling-path rules as before), with its frontier and the URLs it has seen kept in a compact resume token, so a crawl past its deadline carries on in its next walk (each part reads at least one page, so a walk always moves on). New `Configuration.Website` settings: `UseSitemaps` (seed from the sitemaps robots.txt names, else /sitemap.xml, following sitemap indexes; a page whose `lastmod` is older than the walk's `Since` is not reported but its links are followed), `SitemapURLs`, `CrawlDelayMs` (default 1000), `MaxPages` and `RenderTimeoutMs`. The legacy `Autotag` crawl is unchanged.

  Page rendering: `BasePageRenderer` (content-pipeline-base) is a registered way of loading a page as a browser builds it, chosen per source with `Configuration.PageRenderer`. The pipeline ships `Headless` (`HeadlessPageRenderer`), which loads pages in a headless Chromium through Playwright, an optional peer dependency imported only when a page is rendered; one browser is shared and closed after a minute idle. Every request a rendered page makes is refused when it resolves to a private or reserved address (MJ's SSRF guard), checked at every redirect hop (Playwright's route sees only a redirect's first request, so the renderer fetches each request without following redirects: the page's own redirects are checked and followed one navigation at a time, and those of what it loads are followed hop by hop in the route). The page may open no WebSocket. The source's session headers go only to the session's own origins, hop by hop. The crawler reads pages through the source's renderer, and Extract fetches a web page through it when the source names one and its driver has no `Fetch` of its own; a page the renderer reports as an error status fails as an HTTP fetch would. Login works as before, through the Access layer.

- bc39181: Decision adoption: closed-set calls move onto decision models, each behind one switch.
  - **`RunDecisionUse` (ai-prompts)** answers a closed-set call in one of three modes: `Prompt` (the existing path), `Shadow` (the existing path answers; the decision runs beside it and its run records the agreement) or `Decision` (the decision answers; the existing path runs when it fails, cannot be asked, or is unsure). A use defaults to `Decision` only when it needs no threshold or ships a calibration; otherwise `Shadow`, whose runs are the data for its calibration fit.
  - **Conversation routing is on by default.** The routing fits are shifted to a chat's 90%-continue mix, so routing leaves the last agent only when it is at least 70% likely the person moved on. `EnableDecisionRouting` defaults to `true`; `ConversationAgentService.CheckAgentContinuityIntent` is deprecated.
  - **Rubrics** ask numeric criteria, add a `DecisionThenLLM` evaluator (alias `hybrid`) that sends the LLM only what the decision cannot settle, and calibrate per criterion. `LLM` stays the default.
  - **Agents:** the Memory Manager's note gate is on by default; memory dedupe, contradiction detection and the realtime turn moderator run in `Shadow`; Sage turns on decision discovery.
  - **Server:** the restricted-field classifier (`Shadow`) and `ClassifyFeedback` (`Decision`) use decisions; `decisions.restrictedFieldClassifier` and `decisions.tagMatch` configure them. Search scopes get an opt-in `DecisionReRanker`.
  - **Tags:** a keyword just under the match threshold asks a `tag-match` decision (`Shadow`); `Decision` mode applies the tag at a calibrated 0.8.
  - **CodeGen:** Smart Field Identification gets an opt-in decision mode (`advancedGeneration.smartFieldDecisionMode`, default `Prompt`).

- c51c6f3: Add `GeminiDecision`, a `BaseDecision` driver for Google's Gemini Decisions API (`POST https://generativelanguage.googleapis.com/v1beta/decisions`), and the `Gemini Decision 1` model (type Decision, `PowerRank` 61, $0.10 per million input tokens, no output charge; up to 1,000 questions, 255 Choice options and 255 Score levels per call, 262,144 input tokens) with two Inference Provider routes: Google direct (`GeminiDecision`, `gemini-decision-1`, preferred) and OpenRouter (`OpenRouterDecision`, pinned `google/gemini-decision-1-20261111`). Gemini's questions and answers use the System One shape, so `GeminiDecision` extends `BaseHostedSystemOneDecision` and adapts the `x-goog-api-key` header, `input` in place of `state`, `total_input_tokens`/`total_output_tokens` usage, and `prompt_feedback.block_reason` input-filter blocks (which fail with the block reason as a failover-eligible `ModelError`). Google's `400` (`INVALID_ARGUMENT` and `invalid_request`) and `403 PERMISSION_DENIED` responses are pinned to failover-eligible `ModelError`, keeping `Default Decision`'s failover loop running while leaving `401` a fatal `Authentication` error. MJ sends text only. `Gemini Decision 1` is not bound to `Default Decision` (which selects `Jev` or `LLM Decision` first), but as an active `Decision` model it joins `Default Decision`'s power-matched fallback list on hosts with a `Google` or `OpenRouter` vendor credential (or `AI_VENDOR_API_KEY__GEMINIDECISION` / `AI_VENDOR_API_KEY__OPENROUTERDECISION`); set `Status = 'Inactive'` on the corresponding model-vendor row to keep `Default Decision` off it.
- cdcbfd1: Unify governed artifact tools and real-time collaborative workspaces across agents and Explorer viewers:
  - Add governed artifact CoreActions and realtime channel / client-tool integrations (`ArtifactWorkspaceChannel`, live Explorer workspace actions, and realtime delegation routing) alongside updated Sage, Query Builder, and Loop agent prompts.
  - Add multi-agent live collaboration presence indicators and cursor/region overlays across Markdown, Slide Deck, Whiteboard, and Spreadsheet viewers plus server Yjs relay awareness (`ArtifactCollaborationServer`).
  - Resolve session-scoped alpha short IDs (e.g. `"D"`) to canonical `MJ: Artifacts` UUIDs in `ResolveEmbeddedArtifactId` and across `ArtifactToolManager`, `DocumentToolLibrary`, `SlideDeckToolLibrary`, and `SpreadsheetToolLibrary`, with frontend UUID guards before SQL `RunView` lookups.
  - Add on-sheet floating charts (`Placement: 'sheet' | 'dock'`), drag/resize handles, comma-separated non-contiguous chart ranges and row/column orientation controls, a full Chart & Range Properties editor modal, and persisted horizontal chart-pane splitter height (`WorkbookSpec.PreferredObjectsPaneHeightPx`) synced across Yjs CRDT, XLSX metadata, and server room checkpoints.
  - Add shared `<mj-context-menu>` overlay component and Docs/Slides/Sheets context-menu helpers with full keyboard navigation, viewport clamping, and mobile long-press support.
  - Fix Explorer conversation chat change-detection (`NG0100`), suppress redundant `"Open Document"` action chips when an artifact is already opened inline, and prevent duplicate prompt emissions.

### Patch Changes

- c17c7be: Editing an active scheduled job's cron or time zone now moves its `NextRunAt` to the new schedule. Before, the job kept the `NextRunAt` computed from the old schedule, so the new one took effect only after one more run. The new `MJScheduledJobEntityServer` recomputes it on save. A `NextRunAt` the caller sets on the same save still wins, and new jobs are still seeded by the scheduler. The Integration schedules screen no longer sets `NextRunAt` to now on every save, so saving a schedule no longer starts a sync right away.
- 7747b73: Wave 4.4 two-tier L1 frozen CoW + L2 Redis HASH cache, Redis Stream cluster invalidation sequence, cross-replica GraphQL PubSub fan-out, multi-tab browser invalidation multiplexer, and coalesced metadata storage persistence:
  - `@memberjunction/core`: cache per-slot PK array indices via `WeakMap` in `LocalCacheManager.ApplyRowChanges` for $O(\Delta)$ Copy-on-Write row updates, compute `maxUpdatedAt` incrementally on non-displacing updates, delegate in-place row deltas via `ILocalStorageProvider.ApplyRunViewRowDelta`, and add trailing-edge coalesced/serialized `ScheduleSaveLocalMetadataToStorage` on `ProviderBase`.
  - `@memberjunction/redis-provider`: add `TwoTierCacheStorageProvider` (byte-bounded L1 deep-frozen LRU cache with $O(\Delta)$ peer `row_delta` patching in front of L2 Redis), per-row Redis `HASH` storage (`useHashForRunViewSlots`) with Lua `APPLY_RUNVIEW_ROW_DELTA_SCRIPT` (`HSET`/`HDEL`), and atomic cluster epoch + Redis Stream `INCR`/`XADD`/`XRANGE` helpers.
  - `@memberjunction/server` & `@memberjunction/server-bootstrap`: wrap shared Redis cache in `TwoTierCacheStorageProvider` (`WrapSharedCacheWithL1`), register `RedisStreamBroadcastProvider` (`'RedisStream'`) for cluster-wide monotonic `X-MJ-Server-ID` / `X-MJ-Cache-Seq` watermarks and `XRANGE` catch-up, and bridge all non-bespoke TypeGraphQL `@Subscription` topics across pods via `AttachRedisClusterPubSub`.
  - `@memberjunction/graphql-dataprovider`: add `ClientTabInvalidationMultiplexer` electing a single leader browser tab via Web Locks to hold the `CacheInvalidation` WebSocket and relay invalidations + deduplicated catch-up watermarks to follower tabs over `BroadcastChannel` / `SharedWorker`.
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
- Updated dependencies [fcf255e]
- Updated dependencies [3abebb3]
- Updated dependencies [b076358]
- Updated dependencies [f064047]
- Updated dependencies [4ba5642]
- Updated dependencies [44b885a]
- Updated dependencies [e768fd4]
- Updated dependencies [e912249]
- Updated dependencies [e2390f0]
- Updated dependencies [91403f1]
- Updated dependencies [804537f]
- Updated dependencies [f49a2e1]
- Updated dependencies [add9e8f]
- Updated dependencies [acd082e]
- Updated dependencies [e73f729]
- Updated dependencies [8c2b0d0]
- Updated dependencies [8c2b0d0]
- Updated dependencies [7ffe806]
- Updated dependencies [4ffdf7c]
- Updated dependencies [7b84db6]
- Updated dependencies [8c2b0d0]
- Updated dependencies [8c2b0d0]
- Updated dependencies [c5a5197]
- Updated dependencies [041b645]
- Updated dependencies [8c2b0d0]
- Updated dependencies [0fdcb51]
- Updated dependencies [880a114]
- Updated dependencies [fa811cc]
- Updated dependencies [bc39181]
- Updated dependencies [09cdf29]
- Updated dependencies [c67470e]
- Updated dependencies [cb20f0f]
- Updated dependencies [1f24d8a]
- Updated dependencies [5563937]
- Updated dependencies [c51c6f3]
- Updated dependencies [35bffba]
- Updated dependencies [6f1109b]
- Updated dependencies [86326f2]
- Updated dependencies [51972e3]
- Updated dependencies [9532ed3]
- Updated dependencies [a9e640a]
- Updated dependencies [5c9a2f5]
- Updated dependencies [31c2439]
- Updated dependencies [46173bd]
- Updated dependencies [31c2439]
- Updated dependencies [5882617]
- Updated dependencies [9d82caa]
- Updated dependencies [74950be]
- Updated dependencies [f671eff]
- Updated dependencies [4262206]
- Updated dependencies [e9472ef]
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
- Updated dependencies [0bad3a4]
- Updated dependencies [d1bf1c9]
- Updated dependencies [c17c7be]
- Updated dependencies [31c2439]
- Updated dependencies [442014c]
- Updated dependencies [0af123e]
- Updated dependencies [cdcbfd1]
- Updated dependencies [45d6c34]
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
- Updated dependencies [a78d855]
- Updated dependencies [7747b73]
- Updated dependencies [c705137]
- Updated dependencies [579ff91]
- Updated dependencies [3e9d745]
- Updated dependencies [31c2439]
- Updated dependencies [687393c]
  - @memberjunction/feature-pipelines@6.3.0-edge.1
  - @memberjunction/feature-pipelines-engine@6.3.0-edge.1
  - @memberjunction/actions-apollo@6.3.0-edge.1
  - @memberjunction/actions-base@6.3.0-edge.1
  - @memberjunction/actions-bizapps-accounting@6.3.0-edge.1
  - @memberjunction/actions-bizapps-crm@6.3.0-edge.1
  - @memberjunction/actions-bizapps-formbuilders@6.3.0-edge.1
  - @memberjunction/actions-bizapps-lms@6.3.0-edge.1
  - @memberjunction/actions-bizapps-social@6.3.0-edge.1
  - @memberjunction/actions@6.3.0-edge.1
  - @memberjunction/communication-types@6.3.0-edge.1
  - @memberjunction/communication-ms-graph@6.3.0-edge.1
  - @memberjunction/core-entities-server@6.3.0-edge.1
  - @memberjunction/server@6.3.0-edge.1
  - @memberjunction/storage@6.3.0-edge.1
  - @memberjunction/scheduling-engine@6.3.0-edge.1
  - @memberjunction/work-queue-engine@6.3.0-edge.1
  - @memberjunction/ai-core-plus@6.3.0-edge.1
  - @memberjunction/ai-agents@6.3.0-edge.1
  - @memberjunction/task-graph@6.3.0-edge.1
  - @memberjunction/core@6.3.0-edge.1
  - @memberjunction/integration-engine@6.3.0-edge.1
  - @memberjunction/codegen-lib@6.3.0-edge.1
  - @memberjunction/core-entities@6.3.0-edge.1
  - @memberjunction/core-actions@6.3.0-edge.1
  - @memberjunction/ai-prompts@6.3.0-edge.1
  - @memberjunction/computer-use-engine@6.3.0-edge.1
  - @memberjunction/ai-agent-manager@6.3.0-edge.1
  - @memberjunction/ai-anthropic@6.3.0-edge.1
  - @memberjunction/ai-gemini@6.3.0-edge.1
  - @memberjunction/ai-mistral@6.3.0-edge.1
  - @memberjunction/ai-bedrock@6.3.0-edge.1
  - @memberjunction/ai-ollama@6.3.0-edge.1
  - @memberjunction/ai-lmstudio@6.3.0-edge.1
  - @memberjunction/ai-groq@6.3.0-edge.1
  - @memberjunction/ai-openai@6.3.0-edge.1
  - @memberjunction/ai-engine-base@6.3.0-edge.1
  - @memberjunction/ai-vector-dupe@6.3.0-edge.1
  - @memberjunction/search-engine@6.3.0-edge.1
  - @memberjunction/ai-elevenlabs@6.3.0-edge.1
  - @memberjunction/ai-agent-harness@6.3.0-edge.1
  - @memberjunction/generic-database-provider@6.3.0-edge.1
  - @memberjunction/ai-bridge-server@6.3.0-edge.1
  - @memberjunction/testing-integration@6.3.0-edge.1
  - @memberjunction/excel-addin-server@6.3.0-edge.1
  - @memberjunction/content-pipeline@6.3.0-edge.1
  - @memberjunction/content-autotagging@6.3.0-edge.1
  - @memberjunction/record-set-processor@6.3.0-edge.1
  - @memberjunction/rubrics@6.3.0-edge.1
  - @memberjunction/testing-engine@6.3.0-edge.1
  - @memberjunction/react-linter@6.3.0-edge.1
  - @memberjunction/ai-openrouter@6.3.0-edge.1
  - @memberjunction/ai-vectors-memory@6.3.0-edge.1
  - @memberjunction/ai-local-embeddings@6.3.0-edge.1
  - @memberjunction/health@6.3.0-edge.1
  - @memberjunction/ai-azure@6.3.0-edge.1
  - @memberjunction/video-studio@6.3.0-edge.1
  - @memberjunction/external-data-sources@6.3.0-edge.1
  - @memberjunction/messaging-adapters@6.3.0-edge.1
  - @memberjunction/scheduling-engine-base@6.3.0-edge.1
  - @memberjunction/templates@6.3.0-edge.1
  - @memberjunction/predictive-studio@6.3.0-edge.1
  - @memberjunction/database-designer-actions@6.3.0-edge.1
  - @memberjunction/actions-content-autotag@6.3.0-edge.1
  - @memberjunction/actions-peopledatalabs@6.3.0-edge.1
  - @memberjunction/action-runtime-host@6.3.0-edge.1
  - @memberjunction/archiving-action@6.3.0-edge.1
  - @memberjunction/diagnostics-server@6.3.0-edge.1
  - @memberjunction/encryption@6.3.0-edge.1
  - @memberjunction/integration-actions@6.3.0-edge.1
  - @memberjunction/scheduling-actions@6.3.0-edge.1
  - @memberjunction/ai-form-builder@6.3.0-edge.1
  - @memberjunction/entity-communications-base@6.3.0-edge.1
  - @memberjunction/communication-sendgrid@6.3.0-edge.1
  - @memberjunction/archiving-engine@6.3.0-edge.1
  - @memberjunction/esignature@6.3.0-edge.1
  - @memberjunction/work-queue-samples@6.3.0-edge.1
  - @memberjunction/work-queue-server@6.3.0-edge.1
  - @memberjunction/database-designer-core@6.3.0-edge.1
  - @memberjunction/ai-reranker@6.3.0-edge.1
  - @memberjunction/ai-segmentation@6.3.0-edge.1
  - @memberjunction/tag-engine-base@6.3.0-edge.1
  - @memberjunction/ai-recommendations-rex@6.3.0-edge.1
  - @memberjunction/ai-bridge-livekit@6.3.0-edge.1
  - @memberjunction/ai-bridge-ringcentral@6.3.0-edge.1
  - @memberjunction/ai-bridge-teams@6.3.0-edge.1
  - @memberjunction/ai-bridge-twilio@6.3.0-edge.1
  - @memberjunction/ai-bridge-vonage@6.3.0-edge.1
  - @memberjunction/remote-browser-selfhost@6.3.0-edge.1
  - @memberjunction/remote-browser-server@6.3.0-edge.1
  - @memberjunction/ai-vectors-memory-server@6.3.0-edge.1
  - @memberjunction/ai-vectors-pinecone@6.3.0-edge.1
  - @memberjunction/ai-vectors-qdrant@6.3.0-edge.1
  - @memberjunction/ai-vectors-sqlserver@6.3.0-edge.1
  - @memberjunction/ai-vectors-pgvector@6.3.0-edge.1
  - @memberjunction/auth-providers@6.3.0-edge.1
  - @memberjunction/doc-utils@6.3.0-edge.1
  - @memberjunction/external-data-source-databricks@6.3.0-edge.1
  - @memberjunction/external-data-source-mongodb@6.3.0-edge.1
  - @memberjunction/external-data-source-mysql@6.3.0-edge.1
  - @memberjunction/external-data-source-oracle@6.3.0-edge.1
  - @memberjunction/external-data-source-postgres@6.3.0-edge.1
  - @memberjunction/external-data-source-sqlserver@6.3.0-edge.1
  - @memberjunction/external-data-source-snowflake@6.3.0-edge.1
  - @memberjunction/data-context-server@6.3.0-edge.1
  - @memberjunction/queue@6.3.0-edge.1
  - @memberjunction/record-cloning-base@6.3.0-edge.1
  - @memberjunction/record-cloning@6.3.0-edge.1
  - @memberjunction/record-comparison@6.3.0-edge.1
  - @memberjunction/rubrics-base@6.3.0-edge.1
  - @memberjunction/server-extensions-core@6.3.0-edge.1
  - @memberjunction/web-search-engine@6.3.0-edge.1
  - @memberjunction/geo-core@6.3.0-edge.1
  - @memberjunction/ai-assemblyai@6.3.0-edge.1
  - @memberjunction/ai-betty@6.3.0-edge.1
  - @memberjunction/ai-betty-bot@6.3.0-edge.1
  - @memberjunction/ai-blackforestlabs@6.3.0-edge.1
  - @memberjunction/ai-provider-bundle@6.3.0-edge.1
  - @memberjunction/ai-cerebras@6.3.0-edge.1
  - @memberjunction/ai-cloudflare@6.3.0-edge.1
  - @memberjunction/ai-cohere@6.3.0-edge.1
  - @memberjunction/ai-deepinfra@6.3.0-edge.1
  - @memberjunction/ai-fireworks@6.3.0-edge.1
  - @memberjunction/ai-heygen@6.3.0-edge.1
  - @memberjunction/ai-huggingface@6.3.0-edge.1
  - @memberjunction/ai-inception@6.3.0-edge.1
  - @memberjunction/ai-inworld@6.3.0-edge.1
  - @memberjunction/ai-llamacpp@6.3.0-edge.1
  - @memberjunction/ai-minimax@6.3.0-edge.1
  - @memberjunction/ai-siliconflow@6.3.0-edge.1
  - @memberjunction/ai-systemone@6.3.0-edge.1
  - @memberjunction/ai-vertex@6.3.0-edge.1
  - @memberjunction/ai-zhipu@6.3.0-edge.1
  - @memberjunction/ai-xai@6.3.0-edge.1
  - @memberjunction/diagnostics@6.3.0-edge.1
  - @memberjunction/esignature-docusign@6.3.0-edge.1
  - @memberjunction/esignature-dropboxsign@6.3.0-edge.1
  - @memberjunction/esignature-pandadoc@6.3.0-edge.1
  - @memberjunction/dynamic-packages@6.3.0-edge.1

## 6.3.0-edge.0

### Minor Changes

- 9eb002d: Record unique keys as column sets and narrow `EntityField.IsUnique` (#4536). A new `EntityUniqueKey` table, kept in step with the catalog by CodeGen, holds every unique index or constraint as its key columns in order; `EntityInfo.UniqueKeySets` and `EntityInfo.IsUniqueFieldSet` expose them. `IsUnique` is now set only when a column alone is the key of an unfiltered unique index or is the sole primary key column; composite members, INCLUDE columns, filtered or partial indexes and composite primary key columns no longer count. Record cloning reads the key sets for collision checks, unique foreign keys and renames.
- 1dd1af1: Add declarative entity lifecycle policies (`EntityLifecyclePolicyEngine` + `ServerOperationScopeManager` with state machines, per-state field-freeze rules, post-create immutability, and `'Standard' | 'AppendOnly' | 'ServerOperationOnly'` write authority), concurrency-safe scoped document auto-numbering (`DocumentNumberingEngine` + `DocumentSequenceCounter` table), batch/transaction-memoized cross-entity policies (`CrossEntityPolicyEngine` + `PreDelete` data hooks), and typed cross-app capabilities (`AppCapabilityRegistry` / `@RegisterAppCapability`).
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

- 31cc053: Add durable HITL feedback and agent tree budgets, `AgentContextAssembler`, `AgentStepDispatcher`, `DurableEntityA2ATaskStore`, `TaskSecurityEnvelope` least-privilege and taint enforcement, TaskGraph saga compensation with idempotent retries, `GraphEngine` and `CanonGraphEngine` semantic graph runtime with server entity validation, `GetGraphContextAction`, `GraphSearchProvider` RRF search lane, `graphExpand` pipeline stage, and Predictive Studio shadow scoring with PSI drift detection.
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

- a01e840: Add cloud agent harness execution (`CloudSandboxProvider`, `BaseCloudHarnessAdapter`) with `bounded-poll` and `adaptive-wake` async continuation handoff, plus four new registered harness adapters (`AntigravityCliAdapter`, `AntigravityCloudAdapter`, `ClaudeCodeCloudAdapter`, `CodexCloudAdapter`) and their `MJ: AI Agent Harnesses` metadata seeds.
- 7069bfe: Regenerate the class-registration manifests so they include the architecture diagram actions and the Diagnostics server classes.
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
- Updated dependencies [ed5c6e2]
- Updated dependencies [6555a44]
- Updated dependencies [c3a1be6]
- Updated dependencies [7bbc72f]
- Updated dependencies [1ce1b80]
- Updated dependencies [3c4de2b]
- Updated dependencies [5850233]
- Updated dependencies [9cd37bd]
- Updated dependencies [a0079ce]
- Updated dependencies [0ebebfe]
- Updated dependencies [d073171]
- Updated dependencies [7edd599]
- Updated dependencies [16ac431]
- Updated dependencies [9eb002d]
- Updated dependencies [1dd1af1]
- Updated dependencies [87ac205]
- Updated dependencies [18bb8fa]
- Updated dependencies [6049806]
- Updated dependencies [3f95ef5]
- Updated dependencies [63636e0]
- Updated dependencies [abb285b]
- Updated dependencies [ebd9132]
- Updated dependencies [3615622]
- Updated dependencies [4884a47]
- Updated dependencies [5c3d369]
- Updated dependencies [83b1293]
- Updated dependencies [43b22f9]
- Updated dependencies
- Updated dependencies [b2789ee]
- Updated dependencies [31cc053]
- Updated dependencies [d693139]
- Updated dependencies [2641e47]
- Updated dependencies [b332459]
- Updated dependencies [100b9c2]
- Updated dependencies [38de1af]
- Updated dependencies [6bd8271]
- Updated dependencies [1ff0bd4]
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
- Updated dependencies [1ef6a72]
- Updated dependencies [fbbc06a]
- Updated dependencies [7ace3ee]
- Updated dependencies [2b349b9]
- Updated dependencies [d87bb40]
- Updated dependencies [de3d6f9]
- Updated dependencies [c889b72]
- Updated dependencies [36ddd08]
  - @memberjunction/ai-agents@6.3.0-edge.0
  - @memberjunction/core@6.3.0-edge.0
  - @memberjunction/core-entities@6.3.0-edge.0
  - @memberjunction/codegen-lib@6.3.0-edge.0
  - @memberjunction/computer-use-engine@6.3.0-edge.0
  - @memberjunction/generic-database-provider@6.3.0-edge.0
  - @memberjunction/ai-agent-harness@6.3.0-edge.0
  - @memberjunction/server@6.3.0-edge.0
  - @memberjunction/storage@6.3.0-edge.0
  - @memberjunction/core-actions@6.3.0-edge.0
  - @memberjunction/actions-bizapps-social@6.3.0-edge.0
  - @memberjunction/search-engine@6.3.0-edge.0
  - @memberjunction/testing-engine@6.3.0-edge.0
  - @memberjunction/ai-vector-dupe@6.3.0-edge.0
  - @memberjunction/ai-bridge-livekit@6.3.0-edge.0
  - @memberjunction/ai-bridge-teams@6.3.0-edge.0
  - @memberjunction/ai-bridge-twilio@6.3.0-edge.0
  - @memberjunction/ai-bridge-vonage@6.3.0-edge.0
  - @memberjunction/record-cloning-base@6.3.0-edge.0
  - @memberjunction/record-cloning@6.3.0-edge.0
  - @memberjunction/core-entities-server@6.3.0-edge.0
  - @memberjunction/scheduling-engine@6.3.0-edge.0
  - @memberjunction/actions@6.3.0-edge.0
  - @memberjunction/ai-core-plus@6.3.0-edge.0
  - @memberjunction/content-pipeline@6.3.0-edge.0
  - @memberjunction/messaging-adapters@6.3.0-edge.0
  - @memberjunction/integration-engine@6.3.0-edge.0
  - @memberjunction/testing-integration@6.3.0-edge.0
  - @memberjunction/remote-browser-server@6.3.0-edge.0
  - @memberjunction/feature-pipelines@6.3.0-edge.0
  - @memberjunction/feature-pipelines-engine@6.3.0-edge.0
  - @memberjunction/predictive-studio@6.3.0-edge.0
  - @memberjunction/task-graph@6.3.0-edge.0
  - @memberjunction/react-linter@6.3.0-edge.0
  - @memberjunction/ai-engine-base@6.3.0-edge.0
  - @memberjunction/ai-openai@6.3.0-edge.0
  - @memberjunction/ai-xai@6.3.0-edge.0
  - @memberjunction/ai-assemblyai@6.3.0-edge.0
  - @memberjunction/ai-elevenlabs@6.3.0-edge.0
  - @memberjunction/ai-gemini@6.3.0-edge.0
  - @memberjunction/ai-inworld@6.3.0-edge.0
  - @memberjunction/ai-bridge-server@6.3.0-edge.0
  - @memberjunction/ai-huggingface@6.3.0-edge.0
  - @memberjunction/ai-vertex@6.3.0-edge.0
  - @memberjunction/ai-agent-manager@6.3.0-edge.0
  - @memberjunction/rubrics@6.3.0-edge.0
  - @memberjunction/video-studio@6.3.0-edge.0
  - @memberjunction/work-queue-engine@6.3.0-edge.0
  - @memberjunction/database-designer-core@6.3.0-edge.0
  - @memberjunction/ai-form-builder@6.3.0-edge.0
  - @memberjunction/action-runtime-host@6.3.0-edge.0
  - @memberjunction/record-set-processor@6.3.0-edge.0
  - @memberjunction/database-designer-actions@6.3.0-edge.0
  - @memberjunction/tag-engine-base@6.3.0-edge.0
  - @memberjunction/ai-prompts@6.3.0-edge.0
  - @memberjunction/ai-recommendations-rex@6.3.0-edge.0
  - @memberjunction/ai-bridge-ringcentral@6.3.0-edge.0
  - @memberjunction/remote-browser-selfhost@6.3.0-edge.0
  - @memberjunction/ai-reranker@6.3.0-edge.0
  - @memberjunction/ai-segmentation@6.3.0-edge.0
  - @memberjunction/ai-vectors-memory@6.3.0-edge.0
  - @memberjunction/ai-vectors-memory-server@6.3.0-edge.0
  - @memberjunction/ai-vectors-pinecone@6.3.0-edge.0
  - @memberjunction/ai-vectors-qdrant@6.3.0-edge.0
  - @memberjunction/ai-vectors-sqlserver@6.3.0-edge.0
  - @memberjunction/ai-vectors-pgvector@6.3.0-edge.0
  - @memberjunction/actions-apollo@6.3.0-edge.0
  - @memberjunction/actions-base@6.3.0-edge.0
  - @memberjunction/actions-bizapps-accounting@6.3.0-edge.0
  - @memberjunction/actions-bizapps-crm@6.3.0-edge.0
  - @memberjunction/actions-bizapps-formbuilders@6.3.0-edge.0
  - @memberjunction/actions-bizapps-lms@6.3.0-edge.0
  - @memberjunction/actions-content-autotag@6.3.0-edge.0
  - @memberjunction/actions-peopledatalabs@6.3.0-edge.0
  - @memberjunction/archiving-action@6.3.0-edge.0
  - @memberjunction/archiving-engine@6.3.0-edge.0
  - @memberjunction/auth-providers@6.3.0-edge.0
  - @memberjunction/communication-types@6.3.0-edge.0
  - @memberjunction/entity-communications-base@6.3.0-edge.0
  - @memberjunction/communication-ms-graph@6.3.0-edge.0
  - @memberjunction/communication-sendgrid@6.3.0-edge.0
  - @memberjunction/content-autotagging@6.3.0-edge.0
  - @memberjunction/diagnostics-server@6.3.0-edge.0
  - @memberjunction/doc-utils@6.3.0-edge.0
  - @memberjunction/encryption@6.3.0-edge.0
  - @memberjunction/external-data-sources@6.3.0-edge.0
  - @memberjunction/external-data-source-databricks@6.3.0-edge.0
  - @memberjunction/external-data-source-mongodb@6.3.0-edge.0
  - @memberjunction/external-data-source-mysql@6.3.0-edge.0
  - @memberjunction/external-data-source-oracle@6.3.0-edge.0
  - @memberjunction/external-data-source-postgres@6.3.0-edge.0
  - @memberjunction/external-data-source-sqlserver@6.3.0-edge.0
  - @memberjunction/external-data-source-snowflake@6.3.0-edge.0
  - @memberjunction/integration-actions@6.3.0-edge.0
  - @memberjunction/data-context-server@6.3.0-edge.0
  - @memberjunction/queue@6.3.0-edge.0
  - @memberjunction/excel-addin-server@6.3.0-edge.0
  - @memberjunction/record-comparison@6.3.0-edge.0
  - @memberjunction/rubrics-base@6.3.0-edge.0
  - @memberjunction/scheduling-actions@6.3.0-edge.0
  - @memberjunction/scheduling-engine-base@6.3.0-edge.0
  - @memberjunction/server-extensions-core@6.3.0-edge.0
  - @memberjunction/templates@6.3.0-edge.0
  - @memberjunction/web-search-engine@6.3.0-edge.0
  - @memberjunction/work-queue-samples@6.3.0-edge.0
  - @memberjunction/work-queue-server@6.3.0-edge.0
  - @memberjunction/esignature@6.3.0-edge.0
  - @memberjunction/geo-core@6.3.0-edge.0
  - @memberjunction/ai-anthropic@6.3.0-edge.0
  - @memberjunction/ai-azure@6.3.0-edge.0
  - @memberjunction/ai-bedrock@6.3.0-edge.0
  - @memberjunction/ai-betty@6.3.0-edge.0
  - @memberjunction/ai-betty-bot@6.3.0-edge.0
  - @memberjunction/ai-blackforestlabs@6.3.0-edge.0
  - @memberjunction/ai-provider-bundle@6.3.0-edge.0
  - @memberjunction/ai-cerebras@6.3.0-edge.0
  - @memberjunction/ai-cloudflare@6.3.0-edge.0
  - @memberjunction/ai-cohere@6.3.0-edge.0
  - @memberjunction/ai-deepinfra@6.3.0-edge.0
  - @memberjunction/ai-fireworks@6.3.0-edge.0
  - @memberjunction/ai-groq@6.3.0-edge.0
  - @memberjunction/ai-heygen@6.3.0-edge.0
  - @memberjunction/ai-inception@6.3.0-edge.0
  - @memberjunction/ai-lmstudio@6.3.0-edge.0
  - @memberjunction/ai-llamacpp@6.3.0-edge.0
  - @memberjunction/ai-local-embeddings@6.3.0-edge.0
  - @memberjunction/ai-minimax@6.3.0-edge.0
  - @memberjunction/ai-mistral@6.3.0-edge.0
  - @memberjunction/ai-ollama@6.3.0-edge.0
  - @memberjunction/ai-openrouter@6.3.0-edge.0
  - @memberjunction/ai-siliconflow@6.3.0-edge.0
  - @memberjunction/ai-systemone@6.3.0-edge.0
  - @memberjunction/ai-zhipu@6.3.0-edge.0
  - @memberjunction/diagnostics@6.3.0-edge.0
  - @memberjunction/esignature-docusign@6.3.0-edge.0
  - @memberjunction/esignature-dropboxsign@6.3.0-edge.0
  - @memberjunction/esignature-pandadoc@6.3.0-edge.0
  - @memberjunction/dynamic-packages@6.3.0-edge.0

## 6.2.0

### Minor Changes

- b14c72f: Add the personal Chief of Staff (`Chief of Staff`) AI agent, per-user narrowed governance (`MJ: AI Agent User Policies` + `AgentUserPolicyEngine`), 3-Tier Wake Gate on `MJ: User Routines` (`RoutineType = 'AgentWake'`), user-scoped calendar/email/availability actions (`EnterpriseMailboxSecurityGate`), and Communication Dashboard enterprise governance cards.
- cc41d33: Chief of Staff Phase 2: Executive Cockpit, event-driven agent wakes, and a per-user OAuth prototype.
  - **Executive Cockpit (`ChiefOfStaffDashboardComponent`, `@memberjunction/ng-dashboards`).** A new Explorer surface registered as `ChiefOfStaffDashboard` with four tabs: an overview of counts, Priorities & OKRs built from `MJ_BizApps_Tasks: Tasks` when that OpenApp is installed, Approvals & Wakes (one-click Approve/Reject on pending `MJ: AI Agent Requests`, Wake Now / pause / resume on `MJ: User Routines` of type `AgentWake`), and a Governance tab that edits the user's `MJ: AI Agent User Policies` row. Tab, health filter and search round-trip through query params. The cockpit publishes read-only agent context and navigation tools; approvals, policy saves, wakes and task edits are deliberately not exposed to the agent. Metadata adds an opt-in `Chief of Staff` application whose only nav item is the cockpit.
  - **Event-driven agent wakes (`AgentWakeTriggerService`, `@memberjunction/ai-agents`).** When an action-created `MJ: AI Agent Requests` row moves from `Requested` to `Approved`, `Rejected` or `Responded`, or a new inter-agent request is created, `MJAIAgentRequestEntityServer.Save()` upserts a one-shot `AgentWake` routine with the resolved request in `resumeState`, so the owning user's agent runs on the dispatcher's next sweep instead of waiting for its cron. A routing method for inbound utility-mailbox email is included but has no ingestion caller yet.
  - **Per-user OAuth 2.0 (3LO) prototype (`CommunicationUserOAuthService`, `@memberjunction/core-actions`; `@memberjunction/credentials`).** PKCE S256 authorization flow with four enterprise gates (admin opt-in, allowed email domains, allowed tenant IDs, strict principal match) and owner-bound credential storage: `CredentialEngine.StoreUserDelegatedCredential` / `GetUserDelegatedCredential` / `RevokeUserDelegatedCredential`, with `CredentialOwnerMismatchError` thrown when a delegated credential is resolved by a different user. Off by default: the administrator gates (`AllowUserDelegatedOAuth`, `AllowedEmailDomains`, `AllowedOAuthTenantIDs`) live on `MJ: Communication Providers` and credentials are stored through `CredentialEngine`; there are no API routes or token transport implementation yet, and no communication provider consumes the stored token.
  - **Chief of Staff actions.** Approval requests created by the calendar/email, inter-agent and outbound-call actions now carry the `Approval` request type. The agent prompt template and action descriptions name the BizApps entities correctly (`MJ_BizApps_Tasks: Tasks`, `MJ_BizApps_Issues: Issues`) and warn against querying system catalogs.
  - **Review follow-ups.** The approval-creating actions resolve the `Approval` type through `AIEngine.Instance.ResolveAgentRequestTypeID` (the request-type cache shipped with the CRUD key-shape fix) instead of a hardcoded id (new result code `REQUEST_TYPE_NOT_FOUND`); the cockpit resolves the agent by name too. The inter-agent and outbound-call actions are renamed after what they do: `Send Inter-Agent Request` (`SendInterAgentRequestAction`, envelope type `InterAgentCoordinationEnvelope`, delivery mode `InterAgent`; the previous `InterAgentCoS` value is still accepted on in-flight rows) and `Prepare Outbound Call Brief` (`PrepareOutboundCallBriefAction`, `OutboundCallBrief`). `AgentWakeTriggerService` resolves inbound-mailbox senders through `UserCache` (roles loaded) and serializes wake upserts per user, agent and workstream. `CredentialEngine` hides `UserOAuth3LO:*` rows from the shared accessors (`Credentials`, `GetCredentialById`, `GetCredentialByName`, `GetDefaultCredentialForType`), checks the stored owner before overwriting a delegated row, and serializes the delegated create path.

- 10c2311: Add the Clef and Kev decision models and two drivers to reach them. `CloudflareDecision`, in the new `@memberjunction/ai-cloudflare` package, calls Cloudflare's Clef and Clef-flash on Workers AI (`@cf/cloudflare/clef`, `@cf/cloudflare/clef-flash`); its account ID comes from a `<accountId>:<apiToken>` key, a credential's `accountId`, or `CLOUDFLARE_ACCOUNT_ID`, and `CLOUDFLARE_WORKERS_AI_BASE_URL` or a credential's `endpoint` routes it through an AI Gateway. `SystemOneDecision`, in the new `@memberjunction/ai-systemone` package, calls any server with a `/v1/systemone` route (Kev's own server, llama.cpp's `llama-server`, TypeSafe), with the endpoint from an `API Key with Endpoint` credential or `SYSTEMONE_BASE_URL` and an optional bearer token. The System One wire mapping that Jev, Kev and Clef share moves out of `OpenRouterDecision` into a new `BaseSystemOneDecision` in `@memberjunction/ai`; `OpenRouterDecision` keeps its behaviour, statics and constructor, except that a key resolved from an AI Credential binding now sends the credential's `apiKey` as the bearer token instead of the credential's JSON, and a key that starts with `{` but is not valid JSON now fails before any request instead of being sent whole as the token. Metadata adds the `Cloudflare` and `System One Endpoint` vendors, the `Clef` and `Clef-flash` models, and `Kev-0.8B`, `Kev-4B`, `Kev-9B` and `Kev-27B` (Kev-4B also on OpenRouter, as `jaredpalmer/kev-4b-20260924`), with their limits and prices. The `Default Decision` prompt's bindings are unchanged. The one change in default behaviour: as active `Decision` models, the new models join the power-matched fallback candidates of any Decision prompt that does not require specific models, after its bound models, and only when their credentials resolve. `Default Decision` fails over across models (its `FailoverStrategy` is the column default, `SameModelDifferentVendor`, which `AIDecisionRunner` treats as the whole candidate list), so a call reaches one of them when every credentialed candidate ahead of it (Jev, when its key is set, and `LLM Decision`) has failed with an error that allows failover. Kev-4B on OpenRouter resolves with the OpenRouter key Jev already uses. A missing account ID, token or endpoint, or an API key that starts with `{` but is not valid JSON (a legacy `AI_VENDOR_API_KEY__*` value or runtime `apiKeys` entry; bound AI Credentials always arrive as valid JSON), fails a call before any request with a `NoCredentials` error that allows failover, so a misconfigured fallback does not stop the failover loop and a malformed key's text is never sent as a token.

  `BaseModelRunner` in `@memberjunction/ai-prompts` now finds a `ModelVendor` credential binding on any Active row of a model on a vendor, Inference Provider rows first, both when it checks whether a candidate has a credential and when it resolves one. It used to read only the first Active row, so for any model with both a Model Developer row and an Inference Provider row on one vendor (Clef and Clef-flash on Cloudflare, and many existing models, such as Claude 4.5 Opus on Anthropic, Grok 4 on x.ai, Gemini 3 Flash on Google and the OpenAI embedding models), a credential bound to the Inference Provider row was found only when that row happened to load first, which depends on the rows' keys. A binding on another model's row still does not apply. The fix applies to every runner built on `BaseModelRunner` (prompts and agents, embeddings, rerankers, image and media generation, and decisions), not only to decisions.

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

- 7384dd6: Conversation forks: a conversation is Main (the messages with no branch) plus forks (`MJ: Conversation Branches`). A fork starts at a message and shows as a chip under it (kind icon, up to three avatars, message count, name, last activity); it opens as a full view where the inherited history sits faded behind a dashed rail, up to a fork marker, and the fork's own messages behind a solid rail. "Fork from here" on one of your own messages opens a new fork that replaces that message at once (it starts from the message before it, the composer starts with the message's text, the fork is created on the first send and named from that message, and leaving without sending creates nothing), Edit ("Save as fork"; the original message stays) and Regenerate (the first answer stays) each start a fork. A Forks button lists every fork, nested under its parent, with All and Mine filters. Everyone who can see a conversation sees its forks and who started each one. What a person is looking at is per person and in memory; nothing about the view is stored on the conversation, and changing the view ends an active voice session.
  - New entity `MJ: Conversation Branches` with `Kind` (Fork, Edit, Regenerate; default Fork), `SourceDetailID` and `UserID`; new columns `ConversationDetail.BranchID` and `ConversationDetail.ReplacedAt` (migration, so `minor`).
  - New authorization `Conversations: Fork`, granted to the UI role. The server refuses to create a fork for a person without it; deny it to a role to turn forking off for that role's members. Each person can also switch forking off in My Profile ("Fork when I edit or regenerate"; user setting `mj.conversations.forking.v1`).
  - When forking is off for a person, Edit and Regenerate change the latest turn in place: Regenerate (latest answer) and "Save and resend" (latest user message) hide the current answer and run the agent again; earlier user messages can still be edited ("Save", shown as edited). A replaced answer keeps its row (`ReplacedAt` and `HiddenToUser` set) and is left out of the chat, export, pins, the mobile transcript, rubric subjects, the returning-visitor recap and every agent context read (`ConversationEngine.LiveRowsFilter` and `IsReplacedRow`). A turn a fork depends on is not changed in place.
  - Every writer sets `BranchID` itself (null is Main): the composer and its agent turns, `AgentRunner`, the task-graph deliverer, an agent request resumed from the Agent Requests dashboard or API (the fork of the message that started the run) and realtime transcripts (a voice session's fork is fixed when it starts). The server no longer stamps it and refuses a `BranchID` that names a fork of another conversation.
  - A fork that still has its own messages or child forks cannot be deleted on its own (its messages would move into Main); deleting the conversation deletes its forks and messages.
  - `ConversationEngine` gains `CreateFork`, `ForkPointFrom`, `EditForkPoint`, `RegenerateForkPoint`, `SourceRowsFilter`, `BuildForkSummaries`, `LoadForkSummaries`, `ForkDisplayName`, `LiveRowsFilter` and `IsReplacedRow`.
  - **Removed public Angular API** (the ParentID-based thread panel; a host app that binds any of these must drop the binding): `ConversationChatAreaComponent`'s `ThreadId` input and `ThreadOpened`/`ThreadClosed` outputs; the `ThreadPanelComponent` export; `ConversationWorkspaceComponent`'s `OpenThread`, `CloseThread` and `SelectedThreadId`; `ChatConversationsResource`'s `SelectedThreadId`, `OnThreadOpened` and `OnThreadClosed`; `MessageListComponent`'s `ReplyInThread` and `ViewThread` outputs. Their deprecated camelCase aliases (`threadId`, `threadOpened`, `threadClosed`, `openThread`, `closeThread`, `selectedThreadId`, `onThreadOpened`, `onThreadClosed`, `replyInThread`, `viewThread`) are removed with them.

  Message-anchored scope: every reader of one conversation reads one path through `ConversationScope` (`LoadScope`, `TrunkScope`, `ScopeFilter`, `ScopeSubquery`, `IsInScope`, `FilterToScope`, `ArtifactVersionScopeFilter`): the open view in the chat (window, pins, artifacts, agent polling, export, voice start), and Main for the mobile app, the realtime widget, meeting transcripts, the conversation overview, rubric subjects and the returning-visitor recap. Artifact history is path-aware: the viewer takes a `Scope` input and lists only the versions a message on the path links (any direction) or that no message links, labels a gap as `v4 · from v2`, and falls back to the newest visible version with a notice. Search results carry the fork of each hit; opening one opens that fork, or Main. Skip requests carry `conversationBranchID` from the reply's fork, so Skip Brain keeps one mirror record per path.

- 59e32e0: Add Diagnostic Bundles: scoped diagnostic sessions that capture server logs, SQL and traces and client logs, network, telemetry and breadcrumbs; a two-stage scrubber; the `.mjdiag` archive format with structural verification; X25519 + AES-256-GCM envelope encryption; an MJAPI intake endpoint with quarantine-then-promote storage; automated findings; and CLI and Explorer surfaces. Adds the diagnostic session, chunk and bundle tables and their metadata. Adds the `MJ: Diagnostic Sender Registrations` table: a sender enrols once with a one-time registration code, then signs every intake request with `MJDiag-Ed25519`, so the intake endpoint reads no API key. Adds the `Diagnostics.IssueSenderRegistrationCode` and `Diagnostics.EnrolSender` remote operations and the `Diagnostics Sender Key` and `Diagnostics Intake Key` credential types. Adds `SanitizeForLog` to `@memberjunction/global`. `BaseServerMiddleware.Initialize` and `ConfigureExpressApp` now receive an optional `ServerMiddlewareContext` that carries the server's `ApiRoute` builder. The Slack messaging extension and the component-registry auth example log request values on one line. `Diagnostics.RevokeSender` and `Diagnostics.ReactivateSender` revoke and reactivate a sender; a direct save of a sender registration needs `Diagnostics: Manage Intake` and cannot change its status, key, code or timestamp fields. The `MJ: Diagnostic Sender Registrations` form has **Revoke** and **Reactivate** toolbar buttons that call these operations. `FormToolbarActionLifecycleContext` in `@memberjunction/ng-base-forms` gains an optional `Injector` (the form container's injector), so a toolbar action can resolve Angular services such as `MJConfirmService`. `BaseFormComponent.RefreshRecord` accepts an optional `{ ShowSuccessNotification: false }` that skips the "Record refreshed" notification. The intake routes and `POST /enroll` answer 503 when the registration lookup fails. Adds the `Diagnostics.External.AllowUnscrubbedSend` setting: a bundle sent to an external collector must be built with literal scrubbing unless it is `true`. `Diagnostics.GetMySessionStatus` returns `CaptureEnabled` and `RequireLiteralScrubbing`. Diagnostics access comes only from the `Diagnostics: *` authorizations (directly or through a parent authorization) or the Owner user type. The `GetServerTelemetry*` queries in MJServer's `TelemetryResolver` now need Owner privileges or the `Diagnostics: Run Sessions` authorization. `WithoutDiagnosticCapture` in `@memberjunction/core` suppresses capture only in the current async context when a context provider is registered. `GraphQLDataProvider.ClearClientCache` also deletes the `MJ_Diagnostics` IndexedDB database. `mj diag` reads the private key from `--private-key-file` or `MJ_DIAG_PRIVATE_KEY`. MJServer logs only the user ID for a verified token.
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

- 1cb1d52: Login Studio: design the Explorer sign-in page on the default theme.
  - **Schema:** `MJ: Themes` gains `LoginScreen` (published) and `LoginScreenDraft`. `MJThemeEntityExtended`
    refuses a design the login screen cannot draw safely (`StoredLoginDesignProblems` in
    `@memberjunction/theme-engine`, the same contract the editor checks).
  - **App:** Login Studio (`LoginStudioResource`) edits blocks, layout, background and colors, saves a draft
    and publishes it.
  - **Public route:** `GET /auth/login-screen` serves the default Active theme's published design, logos and
    seeds, sanitized (`SanitizePublicLoginScreen`) on the server and again in the browser. Drafts are never
    served to anonymous visitors; signed-in users who can read themes can read them.
  - **Login screen:** `<mj-explorer-app>` draws a published design through `<mj-login-region>` and wears the
    default theme's brand colors before sign-in. A host's `mjLoginSlot` templates still win;
    `UsePublishedLoginScreen = false` keeps the screen as the host's own inputs and CSS draw it.

- e69634e: Add interactive architecture diagrams. `@memberjunction/ai-diagrams` validates an MJ Diagram spec (workflow, lifecycle, sequence, dataflow), renders a self-contained SVG whose colors come from `--mj-*` design tokens, and mounts a click-to-inspect viewer with path tracing. New CoreActions `Render Architecture Diagram` and `Get Architecture Diagram Reference`, with `Data Visualization` skill and `Research Report Writer` agent metadata. `@memberjunction/ng-markdown` upgrades embedded diagrams in place, and the `@memberjunction/ng-artifacts` SVG viewer shows every SVG artifact sanitized with `MarkdownService.SanitizeHtml` and inside a shadow root, so the artifact's own CSS stays in the preview. The viewer's `SafeSvgContent` property is removed.
- 230cdad: Add two decision models, each with a driver for its vendor's own API. Both are unmeasured in MJ, and their probabilities are not calibrated.
  - **SubQ Snap** (new vendor Subquadratic, PowerRank 43): `SubQDecision` in `@memberjunction/ai-systemone` speaks SubQ's System One API (`subq-snap-preview`, public preview). A 402 is `NoCredit`, and a 403 or 422 a `ModelError`.
  - **Mercury Decide** (Inception Labs, PowerRank 44): `InceptionDecision` in `@memberjunction/ai-inception` speaks Inception's System One API (`mercury-decide`). A 402 is `NoCredit` and a 422 a `ModelError`. Also served through OpenRouter (`OpenRouterDecision`).

  Shared in `@memberjunction/ai`:
  - `BaseHostedSystemOneDecision`, the base of the fixed-endpoint System One drivers: endpoint precedence (constructor, credential, default), the vendor's error message, and the missing-key check.
  - `ReadSystemOneErrorMessage` (the vendor's message from an error body), `RedactSecret`, and the protected `GetHTTPErrorType` hook (a status's error type, attached as a failover-eligible classification).

  Changes to existing drivers:
  - `SystemOneDecision` and `PerplexityDecision` error messages also read SubQ-style `detail` objects, and an empty `detail` falls through to `error`.
  - Every `BaseSystemOneDecision` driver redacts the API key (for `CloudflareDecision`, also its token alone) from HTTP error messages, before any truncation and again after the vendor message is decoded; a key under 8 characters is left as is.
  - `PerplexityDecision` now extends `BaseHostedSystemOneDecision`, with no change in behaviour.

  **Default Decision.** Its bindings are unchanged, but every active Decision model joins its power-matched fallbacks, ordered by PowerRank distance from its target (57). Mercury Decide and SubQ Snap are the last. A fallback is tried only when one of its rows has a credential: an OpenRouter key (as for Jev), a credential bound to the Inception Labs or Subquadratic vendor, or a default `API Key` credential is enough. To keep a model out, set its row's `Status` to `Inactive`.

- c0ebd97: New package `@memberjunction/actions-peopledatalabs`: a table-agnostic People Data Labs client
  (bulk person enrichment with education and employment history, person search, a size-1 count, and
  the free school autocomplete and cleaner), a credentials resolver (a company's `People Data Labs`
  Company Integration credential, else `PDL_API_KEY`), and the `People Data Labs - Enrich People`
  action, which returns data and writes nothing. Adds the `People Data Labs` row to `MJ: Integrations`
  (new `metadata/integrations/`) and registers the package in both server bootstrap manifests.
- 7dc604e: Add Perplexity's `pplx-decider-v1-27b` as a Decision model. `PerplexityDecision`, in `@memberjunction/ai-systemone`, calls Perplexity's Decisions API (`POST https://api.perplexity.ai/v1/decisions`, the model's only managed host) with a Perplexity API key as the bearer token; the endpoint can be overridden by the constructor or a credential's `endpoint`, and a missing key fails before any request with a `NoCredentials` error that allows failover. Metadata adds the `Perplexity` vendor (credential type `API Key`) and the `Perplexity Decider v1 27B` model, with Perplexity's limits (128 questions, 255 options, 10 levels, 262,144 input tokens) and price ($0.04 per million input tokens, output free). The `Default Decision` prompt's bindings are unchanged; as an active Decision model the Decider joins its power-matched fallbacks, after Jev and `LLM Decision`, once its key resolves.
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

- 4d647e6: Add Rubrics, a core way to score any record against a published set of weighted criteria.

  What ships:
  - Schema for rubrics, versions, criteria, scales, anchors, bands, evaluations, and score rows, plus layered consensus views. Published versions are frozen. Raw writes to a frozen row throw 51101–51110. A draft version delete is an `INSTEAD OF DELETE` trigger. `MJ: Test Rubrics` is deprecated in metadata.
  - `RubricScoring` and `RubricVersionDiff` in `@memberjunction/rubrics-base`. The outcome ladder is Incomplete, NotApplicableFailure, GateFailed, Passed or BelowThreshold, then Scored. The publish base is the highest Published or Retired version.
  - `@memberjunction/rubrics`: LLM, agent, deterministic, and human evaluators. Actions are Evaluate Record Against Rubric, Get Rubric, Get Rubric Subject, Get Rubric Consensus, Create Rubric Draft, and Submit Human Rubric. Create Rubric Draft and the architect import do not publish. The evaluation agent does not call Get Rubric Consensus.
  - Presentational widgets in `@memberjunction/ng-rubrics`, Explorer forms, and a Rubrics application. The agent form has a Rubrics tab.
  - Six guide-example rubrics stay Draft. Seven agent rubrics publish at 1.0.0 and bind to their agents. Marketing Agent is not bound. Shipped self-check links and the sampling job stay Disabled. A test that already has an `llm-judge` oracle keeps it.
  - Testing: rubric resolution, a `rubric` oracle, judge calibration, per-criterion spread on `--flaky-check`, `mj rubric`, and `mj test promote-criteria`. `Test.RubricID` and `TestSuite.RubricID` select a rubric. `TestSuiteRun.Score` is stored.
  - The deterministic integration bundle is IT98 at sequence 49.

  `GeneratePluralName` keeps the head of a name verbatim and pluralizes only the tail, preserving that tail's case. A linear scan finds the tail, so `user_profile` and `userProfile` no longer produce the same view name, a leading character such as Ä stays on the head, and `Contact Person` pluralizes to `Contact People`. The base view for a criterion is `vwRubricCriteria`.

- 539dfe3: Add Semantic Graph substrate (`MJ: Graph Types`, `MJ: Graph Concept Types`, `MJ: Graph Authority Tiers`, `MJ: Graphs`, `MJ: Graph Concepts`, `MJ: Graph Edge Types`, `MJ: Graph Edge Type Endpoints`, `MJ: Graph Edge Providers`, `MJ: Graph Edges`, and `ContentSource.GraphID`), Content Pipeline `GraphStage` with `EntityGraphOverlayStore` and `DeterministicConceptSynthesizer`, deterministic `TaskGraph` DAG similarity & workflow health telemetry in `@memberjunction/ai-core-plus`, and Semantic Graph & Canon Explorer UI in `@memberjunction/ng-graph-view` and `@memberjunction/ng-dashboards`.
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

- b0b2cc9: Add Video Studio (`@memberjunction/video-studio-core`, `@memberjunction/video-studio`, `@memberjunction/video-studio-render-worker`), including the Video Studio orchestrator agent and its Pre-Production, Render, Critic, and Repair stages, deterministic G1–G6 quality gates and rubric scoring, optional spoken voiceover narration (`VideoNarrationSpec.Enabled`) with automatic `<audio>` track injection in `BuildRenderBundle`, the isolated HyperFrames render worker and `LocalWorker`, `Remote`, and `Docker` render drivers, the Video Studio application (`Productions`, `Brand Kits`, `Archetypes`) with a built-in `ng-conversations` right-side slide-in copilot pinned to the Video Studio agent, the `Video Production` artifact type and viewer plugin, the `Produce Video` action, and the `VideoStudio.SetupHealth` remote operation and setup health card. Add general `MJ: Brand Kits` (`@memberjunction/ng-brand-kits`) for shared palette, typography, logo, voice, and generation policy management. The Video Studio pages share one right-side slide-in (chat from the first open, the brief above the composer, Iterate on the same conversation), pages can hide the floating chat bubble with `SuppressChatOverlay` in their agent context, and `@memberjunction/ng-brand-kits` adds a brand kit creator with a live preview. Add video generation (`BaseVideoGenerator`, `AIVideoRunner`, the Black Forest Labs FLUX 3 video driver, the `Generate Video` action, and `Per Second` pricing unit support), pre-call generation spend-cap enforcement, and FLUX.2 Pro endpoint, polling, and reported-cost recording fixes. Generated assets are always disclosed in the viewer, inline preview, review notes, and manifest provenance, never stand in for data or `NeverInvent` items, and any integrity criterion failure or synthetic person violation blocks delivery even when repair rounds are exhausted.

  Add the `Consult` sub-agent chat-handling channel (`AIAgent.ChatHandlingOption`, `AIAgent.MaxSubAgentConsultRounds`, `AIAgentRelationship.ChatHandlingOption`), caller-chosen sub-agent configuration presets (`AIAgentRelationship.ConfigurationPresetID`), sub-agent consultation and `resumeRunId` resumption across child, related, parallel, and native sub-agent paths, and root escalation to `MJ: AI Agent Requests` when consult rounds are exhausted. Add peer-to-peer Sage transfers (`Handoff` step type, inline `mj-agent-handoff-card`, conversation ownership chrome, and `FollowHandoffs` messaging-adapter support). `SaveAgentRunMedia` now persists `FileID` on `MJ: AI Agent Run Medias` rows, the artifact viewer registers dedicated Video and Audio plugins, and `AgentScheduledJobDriver` forwards `ConfigurationID` when starting scheduled agent runs.

  Task graphs opted in through agent metadata (`enableTaskGraphs`) now run through `LoopAgentType` with merged prompt parameters and parent hierarchy cycle guards. Explicit `@Sage` mentions or clicking Return to Sage ends specialist agent continuity in every conversation. Follow-up messages to a continued specialist agent resolve that agent's own configuration preset rather than forwarding the conversation manager's preset. Typing a reply in the conversation thread resumes an open sub-agent consult escalated to the user, matching the requests dashboard flow. `ChatHandlingOption = 'Retry'` re-prompts the loop and returns a sub-agent's question to the parent as a result rather than ending the run, capped by the unproductive-retry limit. Claude Opus 5.5, Claude Fable 5.1, Claude Sonnet 5.5, and Gemini 3.8 Flash now declare Image and File (and Gemini also Audio and Video) input modalities; Computer Use auto-select now picks Claude Opus 5.5 or Claude Fable 5.1 instead of the text-only fallback, which can change that feature's cost, and chat file attachments turn on for agents using these models. Also harden regex parsing in `@memberjunction/ai-form-builder` and `@memberjunction/database-designer-core` against polynomial backtracking (ReDoS).

  The Video Studio render worker requires Node >= 22 and system `ffmpeg` on `PATH`; the `Docker` render driver is recommended for production deployments.

- 49e0bd8: Add the MemberJunction Durable Work Queue and Messaging Framework:
  - **Core & Data Layer**: Transport-neutral queue contracts, database schema and entities for transports, topics, subscriptions, messages, deliveries, and deduplication ledger, backed by guarded-write stored procedures (`spWorkQueue*`) with SQL Server and PostgreSQL support.
  - **Transports**: Native Database transport driver, consumer, and operator; AWS transport (`@memberjunction/work-queue-aws` with SNS topic publishing, SQS FIFO consumer, visibility-timeout leases, dead-letter redrive, binding validation, and LocalStack conformance); and in-memory reference transport.
  - **Runtime & Host**: Competing-consumer `WorkQueueHost` (supporting continuous daemon and one-shot `RunOnce` container modes), `WorkQueueSweeper` (handling lease expiry and retention purging under a distributed sweep lock), REST publish endpoint (`POST /work-queue/topics/{topic}/messages` with API-key and scope authorization), and seven Remote Operations for operator control (`WorkQueue.GetSubscriptionStats`, `ReplayDeadLetter`, `DiscardDelivery`, `ValidateBindings`, etc.).
  - **Operator Surface**: Explorer `WorkQueueDashboard` with Overview, Dead Letters (envelope/payload inspection and replay/discard), Partitions (blocked, in-flight, and idle keys), and Bindings validation tabs, plus a new "Work Queue" application record.
  - **Tooling & Samples**: `mj queue` CLI commands (stats, dead-letters, partitions, replay, discard, backlog, work, export-topology, import-bindings, validate-bindings) and `@memberjunction/work-queue-samples` (`HelloWorldHandler` with sample topologies).

### Patch Changes

- 709de1a: Anonymous realtime sessions are now isolated per visitor (#4931). Before, every anonymous visitor (a web-widget guest or an anonymous magic-link invitee) authenticated as the one shared Anonymous user, and the realtime session write gates compared only that user id, so a visitor who learned another visitor's session id could relay into it, close it, heartbeat it, drive its remote browser, or restore its state into a new session.
  - `UserInfo.AnonymousVisitorID` (`@memberjunction/core`) carries the token's `mj_sid`. An anonymous token without `mj_sid` is refused at sign-in.
  - One scope identity per session (`ResolveSessionScopeIdentity`, `@memberjunction/server`): the token's resource scope (`MagicLinkScope.ResourceID`) when it carries one, else the anonymous visitor's `mj_sid`. `SessionManager` stamps it as the session conversation's `ExternalID`, and `AuthorizeSessionAccess` compares it. A widget guest's resource scope is its `mj_sid`; redemptions of one resource-scoped anonymous invite share that scope by design and keep matching the `{{ScopeResourceID}}` row filters; redemptions of an unscoped multi-use invite are told apart by `mj_sid`.
  - All five write gates (`LoadOwnedRealtimeSession`, `AgentSessionResolver`, `RemoteBrowserActionResolver`, and the `lastSessionId` restore paths in `RealtimeClientSessionResolver`) go through `AuthorizeSessionAccess`.
  - `MJ: Conversations` and `MJ: AI Agent Sessions` (`@memberjunction/core-entities-server`) refuse an anonymous visitor changing `ExternalID` / `ConversationID` on an existing row, so the ownership key cannot be rewritten through generic CRUD under a role whose row filter is by user id. That includes a transaction group's `'Use'` variable on the key or on `ID`, which sets its field after validation; the protected-`Config` check on `MJ: AI Agent Sessions` also refuses a `'Use'` variable on `Config` or `ID`.
  - A named user with a resource-scoped link may also use its own session on a conversation that carries no scope stamp (one started from the Conversations app) when it can read that conversation; a conversation stamped with another scope, or one it cannot read, is still refused. `LoadSessionConversationScope` reports whether the read succeeded.
  - `SessionManager.CreateSession` refuses an anonymous caller that supplies a conversation it cannot read or whose `ExternalID` is not its own scope identity.
  - `POST /widget/session/refresh` now requires the current guest token as `Authorization: Bearer <token>` (accepted up to 300 s after it expires) plus a `DPoP` proof signed by the key the widget registered at mint (`proofKey` in the mint body; its RFC 7638 thumbprint is the token's `cnf.jkt`). It keeps the token's `mj_sid`, so a refreshed guest keeps its session, its row filters and its session-events subscription. A guest session ends 12 h after its first mint (`mj_sid_iat`, `MAX_GUEST_SESSION_SECONDS`); no token outlives that, and refresh is refused once less than 120 s remain (`MIN_REFRESHED_TOKEN_SECONDS`), so the widget's last refresh restarts the session instead of looping into the rate limiter. The proof protocol (`CreateProofOfPossessionKey`, `CreateProofOfPossessionJwt`, `VerifyProofOfPossessionJwt`, `ComputeJwkThumbprint`) is in `@memberjunction/global`. `WidgetKeyClient` (`@memberjunction/ng-realtime-widget`) and `WidgetSessionClient` (`@memberjunction/realtime-widget`) register the key and sign each refresh. When the server refuses a refresh (401/403), the web widget mints a new session and tells the visitor; `WidgetSessionError` carries the status. Both clients sign the refresh proof on the server's clock, learned from each issued token's `iat` (the HTTP `Date` header is not readable cross-origin), and the web widget times its refresh on it too, so a visitor whose device clock is minutes off keeps one session instead of restarting it at each refresh. The key needs Web Crypto, which browsers expose only in a secure context, so both widgets now need a host page served over HTTPS (or `localhost`); on a plain `http://` page the web widget shows nothing and logs `[mj-widget] The support widget needs a secure context …` to the console (`StartEmbeddedWidget`, which the embed bundle runs, never rejects).
  - A web-widget guest's text chat shows the agent's reply again. The agent runs as the system user, but since MJ#4791 only a conversation's owner (or a grantee) may write its messages, so every reply save was refused and the widget waited forever. `AgentRunner.RunAgentInConversation` takes a `ConversationWriter` (`@memberjunction/ai-agents`); `ElevateUserPayload` records the guest as `UserPayload.ElevatedFrom`, and `RunAIAgentResolver` passes it, so the reply is written as the guest and the run's own records as the system user. The run's status events (progress, streaming, completion, the liveness pulse) are stamped with the same guest (`StatusUpdateOwnerID`), so the guest's socket receives them; before, they carried the system user's id and the `statusUpdates` filter dropped every one. For an anonymous visitor the owner key is its user id plus its scope identity (`StatusUpdateOwnerKey`), and the filter rebuilds the same key from the connection, so a visitor who sends another visitor's (client-chosen) `x-session-id` does not receive that visitor's events.
  - `@memberjunction/realtime-widget`'s `build` now also runs `bundle`, so `dist/embed/mj-widget.js` is rebuilt with the package instead of only when someone remembers the separate step.
  - When the agent's reply cannot be saved, `RunAgentInConversation` now throws with the reason instead of only logging it. It still runs the artifact and media steps first, so the run's artifacts and `AIAgentRunMedia` are kept; for a caller-supplied `conversationDetailId` (which can never take the reply) it links nothing to that row and keeps only the `AIAgentRunMedia` rows. `RunAIAgentResolver` publishes a failed completion with the reason whenever a run throws, so a fire-and-forget client (the web widget, Explorer) learns of the failure at once instead of waiting out its idle timeout and then reconciling the run as a success.

  **Deploy together:** a widget bundle older than this release cannot refresh and gets 403 at its first refresh; a self-hosted copy of `mj-widget.js` must be replaced with the one this release builds. Guest tokens issued before the deploy carry no `cnf`, so they cannot be refreshed; the updated web widget then starts a new session. An anonymous magic-link session without a resource scope that was started before the deploy is refused after it; the visitor starts a new session.

- 48f77ea: Add `@memberjunction/ai-betty` — a `BaseLLM` provider for **Betty**, the MJ-native
  organization-scoped assistant, registered as `BettyLLM`.

  This sits **alongside** `@memberjunction/ai-betty-bot` rather than replacing it. The two target
  different services with different wire protocols: `BettyBotLLM` exchanges its key for a JWT at
  `POST /settings` and posts `{ input }` to `POST /response`; `BettyLLM` uses the API key directly as
  a bearer and posts `{ message, conversationId }` to `POST /messages`.

  **No breaking change.** `@memberjunction/ai-betty-bot` is untouched, so no existing deployment has
  to move and nobody needs to be contacted or given a deadline. Both can run in one instance;
  migrating a deployment is repointing one `AIModelVendor.DriverClass` from `BettyBotLLM` to
  `BettyLLM`, and rolling back is repointing it back.

  A separate driver class rather than a configuration mode on the existing one, because
  `GetAIAPIKey()` is keyed by driver class — one class serving both protocols would read a single
  `AI_VENDOR_API_KEY__BETTYBOTLLM` for two unrelated services, and a misconfiguration would silently
  send a customer's key to the wrong host.

  Configuration: `BETTY_API_BASE_URL` (required, no default — Betty is deployed per customer, so a
  default risks answering from the wrong tenant) and `AI_VENDOR_API_KEY__BETTYLLM`.

  Notes:
  - Citations keep the legacy response shape (`choices[1]` formatted, `choices[2]` raw JSON with
    `finish_reason: 'references_json'`), so anything already parsing `BettyBotLLM` output survives a
    `DriverClass` repoint.
  - Multi-turn is handled correctly. The legacy provider uses `messages.find(m => m.role === user)`,
    which returns the _first_ match and silently discards follow-ups; this provider sends the latest
    user turn and passes the earlier ones as advisory, non-authorizing `context.text`.
  - Streaming is not implemented yet (`SupportsStreaming` is `false`). The API does support SSE via
    `Accept: text/event-stream`, so this is a follow-up rather than a dead end.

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

- 6849b00: Conversation folders (`MJ: Projects`) get a three-tier permission model: Private (the default for new folders, owner only), Shared (granted to users or roles through `MJ: Resource Permissions` with the new `Projects` resource type) and Public (`OwnerUserID` null). A conversation in a Shared or Public folder is listed for the people the folder is shared with, at the folder's level (View for a Public folder), only when its owner opts in with `inheritFolderAccess: true` in `AdditionalData`; by default it stays visible only to its owner and the people it is shared with. Each folder is shared on its own: a subfolder does not inherit its parent's grants, the same rule the server's read filter applies.

  Only a conversation's owner can move it to another folder, change its owner, or change whether it inherits its folder's access; `MJConversationEntityServer` refuses anyone else, and the list and chat header ask before moving an inheriting conversation into a Shared or Public folder. Only a folder's owner can change its owner or parent, including making it Public; the new `MJProjectEntityServer` refuses anyone else, and nobody can claim a Public folder. `MJ: Projects` updates always baseline on the stored row, so the owner check holds even if a host turns off record-change tracking for folders. Nobody, the server included, can move a folder into itself or one of its subfolders. The server saves `AdditionalData` as compact JSON and refuses a value the list's SQL filter and the parser would read differently, so they agree on whether a conversation inherits. Both checks exempt the server itself and the system user, so agent runs as the system user (for example a widget agent using an update-record action) can still move or change these. The upgrade migration backfills `OwnerUserID` on legacy folders (the folder's creator first), so they do not all become Public, and widens the UI role's read filter on `MJ: Projects` to folders shared with the user or their roles. It leaves conversations alone: inheritance is off until an owner turns it on, so none becomes visible to anyone who could not see it before.

  Folder sharing decides which conversations appear in a person's list. It is not a read boundary on its own: core ships no UI-role row-level security on `MJ: Conversations` or `MJ: Conversation Details`, so a host that needs hard read isolation must supply that RLS.

- 555a3f3: Add the Excel add-in's first release: a unified **Export ▾** toolbar menu across entity grids (both `(Default)` entity views and saved views) and query results grids offers **Open in Excel** alongside snapshot export, downloading a connected workbook that holds no rows and fills, in Excel, with what the person who opens it can see. Inside Excel, the MemberJunction task pane supports connecting to any MemberJunction server (via Office Dialog sign-in or external-browser encrypted connection-code handoff), browsing Applications, Entities, Saved Views, and Query Categories/Saved Queries with parameters directly from any workbook, and managing/refreshing all connected worksheets. New packages `@memberjunction/excel-addin` (workbook contract, typed `ExcelAddin.*` Remote Operations, encrypted sign-in handoff, the add-in pane) and `@memberjunction/excel-addin-server` (a Server Extension that serves the add-in and a per-host manifest, plus the operations' server bodies). Excel signs in through Explorer's new `office/connect` page, which Explorer renders on its own like the OAuth callback, and holds a per-user API key scoped to `view:run` and `query:run`. Off until a host configures the `ExcelAddinServerExtension`; see `guides/EXCEL_ADDIN_GUIDE.md`.
- 513e608: Add pipeline type picker, capability-aware output filtering and validation, Decision-specific constraint editors, and type badges for Feature Pipelines. What each pipeline type can produce is now one rule set, shared by the server, the builder and the save check. A Decision pipeline reads enum values and descriptions from its own entity's fields only; before, it read them from any entity with a field of the same name. An enum reads field metadata only when it sets FromFieldMetadata or lists no values, and only a type that needs listed values (Decision) requires them.

  A Record Process now refuses at save an Infer pipeline its type cannot run, on both tiers and every save path, through the shared MJRecordProcessEntityExtended; the Record Process form also refuses while the builder reports errors. The builder loads and edits CaptureReasoning, and keeps Watermark. Its pickers now show the saved pipeline type, prompt, entity document, target and constraint, not the first option, and a placeholder when the saved value is not offered.

- 91be34f: Gemini Live on Gemini Enterprise (Vertex AI): a server driver and a browser driver. `GeminiEnterpriseRealtime` (`@memberjunction/ai-vertex`) reads `AI_VENDOR_API_KEY__GeminiEnterpriseRealtime` (or a run's key), a JSON string in the shapes `VertexLLM` takes: an inline service account, a key-file path (environment key only), or neither for Application Default Credentials. A client-direct session goes through MJAPI's realtime relay: the mint issues one relay session per call, whose policy writes the Live setup from the connect config and adds a `google-auth-library` bearer token (scope `cloud-platform`) on each upstream open, never at the mint. The browser gets the relay URL, with the ticket in its path, and a pact whose config holds only the response modalities and the avatar's name: no system prompt, no tools, no credential. The upstream is the Vertex AI `v1` Live socket on the location's host (`us` and `eu` on `aiplatform.<location>.rep.googleapis.com`); the mint warns when the location is not `us`, `eu` or `us-central1`. A bridged session uses `@google/genai` in Vertex mode, audio only. The constructor never throws; a key that cannot be read fails the session with a reason that quotes none of it. `GeminiEnterpriseRealtimeClient` (`'gemini-enterprise'`, `@memberjunction/ai-realtime-client`) runs the web SDK in Vertex mode against the relay URL with a placeholder API key that never leaves the page, always states its response modalities (VIDEO while it shows the avatar), and resumes on the same URL. Both Vertex drivers now read their key through shared helpers (`ParseVertexAICredentials`, `VertexKeySourceOf`, `CreateVertexAuthClient`, `VertexGenAIOptions`) and build the `google-auth-library` client themselves instead of passing the deprecated `keyFile` or `credentials` options to `GoogleAuth`: an inline service account becomes a `JWT` client with the `cloud-platform` scope, and a key without credentials still uses Application Default Credentials. **Change to run-key handling in `VertexLLM`: a key may name a key file (`keyFilePath`) only when it is the driver's environment key (`AI_VENDOR_API_KEY__VertexLLM`; `AI_VENDOR_API_KEY__GeminiEnterpriseRealtime` for the realtime driver), byte for byte. A run's key (`apiKeys`), an MJ Credential (the Google Cloud Platform credential type's Key File Path) or any other key that names a key file is refused when the client is created, with an error that does not quote the path; use an inline service account (`serviceAccountJson`) or Application Default Credentials instead.** Environment keys behave as before: MJ reads the key file and builds the client for its `type` (service account, authorized user, impersonated service account, external account, GDCH). The file is now read when the client is created rather than at the first request, and its errors no longer quote the path. `GeminiRealtime` gains the protected `SessionPactFor`. The realtime runtime keeps the new client from being tree-shaken, and the server and browser class-registration manifests register the two drivers. Integration checks RD13 (the avatar from the voiced agent's persona, through the session prep) and RD14 (every realtime vendor DriverClass resolves). Nothing selects the Enterprise driver until its vendor row ships.
- 8992d9d: Regenerate the server class-registration manifests so `ServerBootstrap` imports `AutotagUpload` (`@memberjunction/content-autotagging`), which `@RegisterClass` declares but the committed manifest was missing; `next`'s Build failed the manifest freshness gate on every merge without it. Renumber the Chief of Staff integration test from IT138 to IT157, since IT138 was already the Query Extraction test and the suite-sequencing check requires each IT number to belong to one bundle.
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

- 2ceedb4: Register the record-cloning classes at startup: the server bootstraps depend on `@memberjunction/record-cloning` and load its `RecordClone.*` remote operations (and, through them, the `Clone` record-process work type). All three register the new `MJ: Record Clone Logs` and `MJ: Record Clone Log Items` entity classes.
- e38710c: Regenerate the server class-registration manifests to include `MJDataContextItemEntityServer`, which #5266 added without regenerating them. Until this lands, `next`'s Build job fails "Committed class-registration manifests are STALE".
- 663ff80: Regenerate the class-registration manifests so they include the per-connection integration catalog entities (`MJCompanyIntegrationObjectEntity`, `MJCompanyIntegrationObjectFieldEntity`) and the local dev auth providers (`MJLocalDevProvider`, `LocalDevProvider`). Without them those classes can be tree-shaken out of bootstrapped apps, and `next`'s manifest freshness check fails.
- 49d0d3c: Server-set query parameters, `Context` in query templates, and fingerprint-bound approvals (#4789 A17). All opt-in: a query with no server-set parameter and no `Context`, run without `RequireApproved`, renders and runs exactly as before.
  - **Server-set parameters.** `QueryParameterInfo.IsServerSet` mirrors the new column. `RunQueryParams.ServerParameters` carries values only server code sets; a caller value (`Parameters`) for a server-set parameter, for a name that reaches a composed query's server-set parameter, or for `Context` is refused with an error naming it, and logged. A required server-set parameter with no server value refuses the run. Server values are left out of `AppliedParameters`, bound in materialized reads, and never read from a GraphQL request. `SERVER_ONLY_RUN_QUERY_PARAMS` / `StripServerOnlyRunQueryParams` name `TimeZone` and `ServerParameters`.
  - **`Context` in templates.** `{{ Context.UserID }}`, `UserEmail`, `UserName`, `Now`, `Today`, `StartOfWeek/Month/Quarter/Year`, worked out on the server from the context user, the clock and the run's `TimeZone` (UTC when unset), and only when the template reads them. Query extraction keeps no parameter row for `Context`.
  - **Approvals.** Queries (`Status`), user views, dashboards and components (`ApprovalStatus`): a save that moves the status to Approved records the context user, the time and a fingerprint of the definition as stored (`ComputeQueryFingerprintAsync` and siblings in `@memberjunction/core-entities`); client values for those columns are ignored. `Get*ApprovalStateAsync` reports `Current`, `Stale` or `NotApproved`. New `MJDashboardEntityServer`. `RunQueryParams.RequireApproved` refuses a run unless the query, and each query it composes, has a current approval.
  - **Caches.** The RunQuery result-cache fingerprint (the `CacheLocal` layer and the external-source cache) now covers `ServerParameters` and the `Context` values a query reads; a result that reads `Context.Now`, and a `RequireApproved` run, are never cached.
  - Integration bundle `query-approvals` (IT120).

- 28df136: In-memory vector search is faster, keeps its index current incrementally, and on a server no longer blocks the event loop.

  **`@memberjunction/ai-vectors-memory`** (browser-safe; same public API)
  - **Packed storage.** Vectors are stored in one contiguous typed array with cached norms, not a `Map` of number arrays. `float64` (the default) gives results bit-identical to before. `new SimpleVectorService({ Precision: 'float32' })` halves the memory for embeddings. Results are re-scored with the same kernels, so `FindNearest`, `FindSimilar`, `FindAboveThreshold`, K-Means and DBSCAN return exactly what they did before.
  - **Faster kernels.** Cosine, euclidean and dot product scans are specialised per precision and reuse cached norms. In JavaScript alone, a top-10 cosine search over 20,000 × 1,536 vectors drops from 80 ms to 65 ms. With a metadata filter it drops from 12 ms to 9 ms.
  - **Async variants.** `FindNearestAsync`, `KMeansClusterAsync` and `DBSCANClusterAsync` let a registered `BaseVectorAccelerator` run the work elsewhere. Without one they run in-process.
  - **Incremental index cache.** `SimpleVectorServiceProvider` applies entity saves and deletes to a loaded index in place instead of discarding it. Patching one row takes about 0.2 ms; the old rebuild re-read and re-parsed every row, about 4.4 s of parsing alone for 20,000 vectors. A remote invalidate without record data is re-read in one batched query, once per user an index was loaded as. A stale index keeps serving while it reloads. `InvalidateIndex` now also supersedes a load already in flight, so the next query cannot be answered from rows read before the invalidate.
  - **`SimpleVectorDatabase` no longer serves one user's cached rows to another.** Rows are read as the calling user, but the parsed index was reused whenever the row count matched. A user who could see a different set of rows of the same size got the first user's rows. The cache is now reused only when the rows' keys, `__mj_UpdatedAt` values and vector presence, and the index config, all match. A row whose vector size differs from the rest is now skipped, with one log line, instead of failing every query. An empty query vector now returns a failure response instead of throwing.
  - **`SimpleVectorDatabase` applies metadata filters.** `QueryIndex` used to ignore `filter`, so a search scope's `MetadataFilter` — including a tenant push-down — had no effect on this driver. It is now evaluated in memory (`$eq $ne $gt $gte $lt $lte $in $nin $exists $and $or`), and a filter it cannot apply fails the query instead of running unfiltered. The evaluator is exported as `CompileMetadataFilter`. The driver now also reports `IsReadOnly = true` and `RequiresAPIKey = false`, and `ListVectorIDs` returns the contract's `NextPaginationToken` (it returned `NextCursor`); `SimpleVectorServiceProvider.ListVectorIDs` had the same bug.
  - **Fixes.** A query whose dimensions differ from the index, or an unknown metric, is logged once rather than once per row. `GetVector` and `ExportVectors` return copies, never live storage.

  **`@memberjunction/ai-vectors-memory-server`** (new, server-only)

  Registers a `WorkerPoolVectorAccelerator`. Under 32 concurrent searches the longest event-loop stall drops from 2.5 s to 13 ms. Stores are allocated in `SharedArrayBuffer`, so large searches and clustering run on a worker-thread pool without copying. Exact searches use the optional `usearch` native SIMD backend, but only when its candidate set can be proven complete. Otherwise they fall back to JavaScript. Opt-in HNSW approximate search (`MJ_VECTOR_ANN=1`) is available for very large cosine indexes. Every failure degrades to in-process work. The browser-manifest leakage gate denies the package.

  **`@memberjunction/core-entities-server`.** When the embedder returns an empty vector or throws, `MJQueryEntityServer` now clears the stored vector (both columns and the model ID) and logs the error, as `MJTagEntityServer` already did, instead of keeping a vector computed from the previous text. The save still succeeds.

  **Consumers.** `AIEngine` (notes, examples), `TagEngine` and `QueryEngineServer` use `float32` storage and `FindNearestAsync`. `ClusteringEngine` uses the async clustering methods. `@memberjunction/server-bootstrap` loads the server accelerator, so a standard MJAPI gets it with no configuration.

- Updated dependencies [3b0e8db]
- Updated dependencies [7b4142e]
- Updated dependencies [2d46d11]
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
- Updated dependencies [88cdaf3]
- Updated dependencies [39b35f1]
- Updated dependencies [0cc6b08]
- Updated dependencies [d17de94]
- Updated dependencies [e97d95c]
- Updated dependencies [ff3097d]
- Updated dependencies [79279f2]
- Updated dependencies [3fbda62]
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
- Updated dependencies [4b680f9]
- Updated dependencies [b518dfa]
- Updated dependencies [0eeb89d]
- Updated dependencies [ecf36eb]
- Updated dependencies [52b9fd5]
- Updated dependencies [cc36de5]
- Updated dependencies [9cb815b]
- Updated dependencies [c4645bc]
- Updated dependencies [709de1a]
- Updated dependencies [35012c0]
- Updated dependencies [c159e2f]
- Updated dependencies [eba8ade]
- Updated dependencies [4bf741c]
- Updated dependencies [29129bd]
- Updated dependencies [37891d3]
- Updated dependencies [6ad6434]
- Updated dependencies [18e3602]
- Updated dependencies [155aa45]
- Updated dependencies [4412e85]
- Updated dependencies [6cd23e1]
- Updated dependencies [51634e7]
- Updated dependencies [1d6e3e8]
- Updated dependencies [de2dc2f]
- Updated dependencies [822ed69]
- Updated dependencies [d2db108]
- Updated dependencies [1de408c]
- Updated dependencies [1515a51]
- Updated dependencies [48f77ea]
- Updated dependencies [dfe40a4]
- Updated dependencies [17341cd]
- Updated dependencies [1da00cb]
- Updated dependencies [d43d86e]
- Updated dependencies [92ecdf9]
- Updated dependencies [666c4e6]
- Updated dependencies [1aa4e00]
- Updated dependencies [acf0f5b]
- Updated dependencies [b73b878]
- Updated dependencies [989f7fe]
- Updated dependencies [b699a37]
- Updated dependencies [bd0ee83]
- Updated dependencies [fd2a410]
- Updated dependencies [0dbd455]
- Updated dependencies [a3539d2]
- Updated dependencies [dde482c]
- Updated dependencies [e8b240f]
- Updated dependencies [db39145]
- Updated dependencies [41274aa]
- Updated dependencies [8729a08]
- Updated dependencies [f7a43b2]
- Updated dependencies [971e7de]
- Updated dependencies [91cba84]
- Updated dependencies [8e10354]
- Updated dependencies [b14c72f]
- Updated dependencies [cc41d33]
- Updated dependencies [281724a]
- Updated dependencies [a6a4656]
- Updated dependencies [c671f85]
- Updated dependencies [49f26d9]
- Updated dependencies [660ef45]
- Updated dependencies [961d529]
- Updated dependencies [5e4205c]
- Updated dependencies [10c2311]
- Updated dependencies [a1e9d87]
- Updated dependencies [f75b7b4]
- Updated dependencies [3db39aa]
- Updated dependencies [1a091ac]
- Updated dependencies [f938b65]
- Updated dependencies [ee5c033]
- Updated dependencies [6770aad]
- Updated dependencies [8443fd2]
- Updated dependencies
- Updated dependencies [c0ebd70]
- Updated dependencies [ea1a2fb]
- Updated dependencies [ce55864]
- Updated dependencies [49e0bd8]
- Updated dependencies [8fd1c46]
- Updated dependencies [2ed72d8]
- Updated dependencies [9ec7306]
- Updated dependencies [662d47e]
- Updated dependencies [832c63c]
- Updated dependencies [1580f34]
- Updated dependencies [5da3ad2]
- Updated dependencies [d26183d]
- Updated dependencies [8f370b3]
- Updated dependencies [ed77dd7]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [7be1684]
- Updated dependencies [db50c6b]
- Updated dependencies [e3e5892]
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
- Updated dependencies [9d6f675]
- Updated dependencies [eb3a8d3]
- Updated dependencies [5465489]
- Updated dependencies [3bace5a]
- Updated dependencies [88e6902]
- Updated dependencies [b1a656b]
- Updated dependencies [953086f]
- Updated dependencies [da1a46f]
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
- Updated dependencies [72d8a40]
- Updated dependencies [e1dd673]
- Updated dependencies [664baea]
- Updated dependencies [672b4c6]
- Updated dependencies [f3c6161]
- Updated dependencies [0e5ad68]
- Updated dependencies [35ffb95]
- Updated dependencies [5148534]
- Updated dependencies [bde8832]
- Updated dependencies [d29b5c2]
- Updated dependencies [59e32e0]
- Updated dependencies [5ba2565]
- Updated dependencies [50ba290]
- Updated dependencies [ffb3c0f]
- Updated dependencies [b1295d2]
- Updated dependencies [420fc02]
- Updated dependencies [f68e17b]
- Updated dependencies [d122a41]
- Updated dependencies [0a7c255]
- Updated dependencies [cf97480]
- Updated dependencies [0adaf76]
- Updated dependencies [1a95eaf]
- Updated dependencies [6ecb767]
- Updated dependencies [5ee02db]
- Updated dependencies [0a7c255]
- Updated dependencies [0ff7523]
- Updated dependencies [0ff7523]
- Updated dependencies [3023468]
- Updated dependencies [520bd09]
- Updated dependencies [520bd09]
- Updated dependencies [32fedd8]
- Updated dependencies [f7d5ab5]
- Updated dependencies [b5c11d3]
- Updated dependencies [c4645bc]
- Updated dependencies [ce1a5c3]
- Updated dependencies [fcf8e1c]
- Updated dependencies [d86bcbc]
- Updated dependencies [794660a]
- Updated dependencies [ef182be]
- Updated dependencies [42d701e]
- Updated dependencies [1419678]
- Updated dependencies [a1a7e2c]
- Updated dependencies [555a3f3]
- Updated dependencies [307da67]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [af6f892]
- Updated dependencies [59d47d5]
- Updated dependencies [c4645bc]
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
- Updated dependencies [ea4080e]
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
- Updated dependencies [a8be410]
- Updated dependencies [cd39c95]
- Updated dependencies [b87e4ac]
- Updated dependencies [69e19c5]
- Updated dependencies [d665a6e]
- Updated dependencies [55184f1]
- Updated dependencies [7316ac3]
- Updated dependencies [91be34f]
- Updated dependencies [f5e317c]
- Updated dependencies [6055792]
- Updated dependencies [e5675dc]
- Updated dependencies [8ef5e86]
- Updated dependencies [a1eaf42]
- Updated dependencies [596855c]
- Updated dependencies [fdf6669]
- Updated dependencies [111a5f3]
- Updated dependencies [4c682c1]
- Updated dependencies [7e86ce0]
- Updated dependencies [0b7aed4]
- Updated dependencies [c6d1232]
- Updated dependencies [2274f42]
- Updated dependencies [7e57b48]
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
- Updated dependencies [b054fe5]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [705ab4e]
- Updated dependencies [5df9486]
- Updated dependencies [a7da50b]
- Updated dependencies [5123afa]
- Updated dependencies [5e09eaf]
- Updated dependencies [0f04590]
- Updated dependencies [e533f99]
- Updated dependencies [0c68021]
- Updated dependencies [dd34a5c]
- Updated dependencies [5fed75a]
- Updated dependencies [584fc44]
- Updated dependencies [ad3f44f]
- Updated dependencies [54f4bc1]
- Updated dependencies [1c76559]
- Updated dependencies [465c950]
- Updated dependencies [e51ce8a]
- Updated dependencies [f53d786]
- Updated dependencies [4c0eaec]
- Updated dependencies [bc0503a]
- Updated dependencies [5fe21e5]
- Updated dependencies [1cb1d52]
- Updated dependencies [96daca8]
- Updated dependencies [aa912ca]
- Updated dependencies [1d43161]
- Updated dependencies [bbca6b6]
- Updated dependencies [f3fa01e]
- Updated dependencies [0a75bb2]
- Updated dependencies [52633b4]
- Updated dependencies [f26084f]
- Updated dependencies [9202afc]
- Updated dependencies [c28e243]
- Updated dependencies [08a4cfc]
- Updated dependencies [69bf67c]
- Updated dependencies [fe39606]
- Updated dependencies [542795b]
- Updated dependencies [95e5dd9]
- Updated dependencies [3276daa]
- Updated dependencies [0a27507]
- Updated dependencies [db39145]
- Updated dependencies [f48dffc]
- Updated dependencies [41c2c08]
- Updated dependencies [a0db1fb]
- Updated dependencies [96c44bf]
- Updated dependencies [630bb88]
- Updated dependencies [e69634e]
- Updated dependencies [519d6b2]
- Updated dependencies [7658d68]
- Updated dependencies [7110019]
- Updated dependencies [f2a4171]
- Updated dependencies [e482249]
- Updated dependencies [37e2f6b]
- Updated dependencies [6779eed]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [fcc3f03]
- Updated dependencies [29b6ec3]
- Updated dependencies [0b406e8]
- Updated dependencies [1141164]
- Updated dependencies [44faf83]
- Updated dependencies [58faa68]
- Updated dependencies [230cdad]
- Updated dependencies [0c8adca]
- Updated dependencies [17cc774]
- Updated dependencies [dae1d31]
- Updated dependencies [bfd67c6]
- Updated dependencies [10ba687]
- Updated dependencies [f34cbef]
- Updated dependencies [ecc5658]
- Updated dependencies [8bac4d6]
- Updated dependencies [575bfae]
- Updated dependencies [d6fd68d]
- Updated dependencies [cc9fa3c]
- Updated dependencies [be3dae0]
- Updated dependencies [e6c8f53]
- Updated dependencies [c018cb9]
- Updated dependencies [365e3a1]
- Updated dependencies [80905a1]
- Updated dependencies [5e55474]
- Updated dependencies [d0cea53]
- Updated dependencies [c0ebd97]
- Updated dependencies [315e8f7]
- Updated dependencies [97ad55e]
- Updated dependencies [4c97994]
- Updated dependencies [397ae9a]
- Updated dependencies [7dc604e]
- Updated dependencies [08b3d7b]
- Updated dependencies [35d3c95]
- Updated dependencies [33bd959]
- Updated dependencies [40308bf]
- Updated dependencies [d4e30c3]
- Updated dependencies [a8bda68]
- Updated dependencies [74a3420]
- Updated dependencies [f75f559]
- Updated dependencies [cf6aee6]
- Updated dependencies [7e72c86]
- Updated dependencies [dbc3462]
- Updated dependencies [6e43622]
- Updated dependencies [e9ab27b]
- Updated dependencies [b545842]
- Updated dependencies [0cc6b08]
- Updated dependencies [a17a228]
- Updated dependencies [6e6e3f1]
- Updated dependencies [21175fa]
- Updated dependencies [6b08ebf]
- Updated dependencies [4e4c82d]
- Updated dependencies [5fed75a]
- Updated dependencies [ee1f0d9]
- Updated dependencies [ce758af]
- Updated dependencies [ff73341]
- Updated dependencies [db1528d]
- Updated dependencies [a9614be]
- Updated dependencies [89a5b59]
- Updated dependencies [2cd8411]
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
- Updated dependencies [efbe5f5]
- Updated dependencies [6b0de38]
- Updated dependencies [aee2d53]
- Updated dependencies [279b93e]
- Updated dependencies [5dc3752]
- Updated dependencies [8420f36]
- Updated dependencies [8ed4049]
- Updated dependencies [36380f9]
- Updated dependencies [b3db2aa]
- Updated dependencies [6c8798b]
- Updated dependencies [f0c78c3]
- Updated dependencies [d61b425]
- Updated dependencies [4ef13d6]
- Updated dependencies [5e21f50]
- Updated dependencies [72dd65c]
- Updated dependencies [8b90b41]
- Updated dependencies [35ed7b5]
- Updated dependencies [d0df5a1]
- Updated dependencies [d853bf8]
- Updated dependencies [e293b68]
- Updated dependencies [02bb563]
- Updated dependencies [104125c]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [e78341e]
- Updated dependencies [55c1c58]
- Updated dependencies [7e57b48]
- Updated dependencies [db4e210]
- Updated dependencies [d296edd]
- Updated dependencies [9c2a051]
- Updated dependencies [66fd011]
- Updated dependencies [6a5fb64]
- Updated dependencies [fd84ab1]
- Updated dependencies [0e93e1f]
- Updated dependencies [509d2aa]
- Updated dependencies [68f5c01]
- Updated dependencies [c26b355]
- Updated dependencies [a66f4b0]
- Updated dependencies [196160a]
- Updated dependencies [ed326fb]
- Updated dependencies [afe9eb4]
- Updated dependencies [5513c2a]
- Updated dependencies [90829e3]
- Updated dependencies [ff58383]
- Updated dependencies [1d29837]
- Updated dependencies [14e2a3a]
- Updated dependencies [006a5e7]
- Updated dependencies [ba61c0b]
- Updated dependencies [5986939]
- Updated dependencies [200e634]
- Updated dependencies [14c7719]
- Updated dependencies [fe03f54]
- Updated dependencies [48c974e]
- Updated dependencies [31057d8]
- Updated dependencies [801036d]
- Updated dependencies [7408dbb]
- Updated dependencies [4d647e6]
- Updated dependencies [7bcba8c]
- Updated dependencies [c35f7e5]
- Updated dependencies [808c8c8]
- Updated dependencies [8c120db]
- Updated dependencies [351ba9f]
- Updated dependencies [57096ab]
- Updated dependencies [bea2386]
- Updated dependencies [9a2d7cc]
- Updated dependencies [bb33c77]
- Updated dependencies [1ef460d]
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
- Updated dependencies [9ce70b3]
- Updated dependencies [bc0e36f]
- Updated dependencies [e1942c7]
- Updated dependencies [b4afc13]
- Updated dependencies [2ca8690]
- Updated dependencies [74d44e1]
- Updated dependencies [c7d1170]
- Updated dependencies [79d4f27]
- Updated dependencies [36a3f9e]
- Updated dependencies [b2a9ba1]
- Updated dependencies [a750fa5]
- Updated dependencies [382b9aa]
- Updated dependencies [539dfe3]
- Updated dependencies [7e57b48]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [9b38349]
- Updated dependencies [5931f0d]
- Updated dependencies [d2cb42e]
- Updated dependencies [cbddadb]
- Updated dependencies [d046715]
- Updated dependencies [60bd774]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [ac18db8]
- Updated dependencies [35da130]
- Updated dependencies [72e082b]
- Updated dependencies [5b41d48]
- Updated dependencies [bdea87a]
- Updated dependencies [4b9542c]
- Updated dependencies [28c92e0]
- Updated dependencies [5f707d1]
- Updated dependencies [369e229]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [ba00ac7]
- Updated dependencies [3f92ec2]
- Updated dependencies [48d2b32]
- Updated dependencies [8a5d2c0]
- Updated dependencies [94e3a12]
- Updated dependencies [3d633ed]
- Updated dependencies [d13cf6b]
- Updated dependencies [997fe44]
- Updated dependencies [e7a0efe]
- Updated dependencies [aca4317]
- Updated dependencies [d52f9ba]
- Updated dependencies [3204a32]
- Updated dependencies [a8e162d]
- Updated dependencies [1595b7d]
- Updated dependencies [d0a8dbf]
- Updated dependencies [fbad999]
- Updated dependencies [4840fff]
- Updated dependencies [ec97ad4]
- Updated dependencies [8db8973]
- Updated dependencies [b1b6d3d]
- Updated dependencies [eeee8d4]
- Updated dependencies [3cb20c0]
- Updated dependencies [0e5a4cd]
- Updated dependencies [d1b1958]
- Updated dependencies [e962151]
- Updated dependencies [b968642]
- Updated dependencies [af57e8d]
- Updated dependencies [68a7e3b]
- Updated dependencies [718b01c]
- Updated dependencies [b653746]
- Updated dependencies [d2e89fe]
- Updated dependencies [7b543fb]
- Updated dependencies [d7acea0]
- Updated dependencies [57fea6a]
- Updated dependencies [374b1a4]
- Updated dependencies [2c590b0]
- Updated dependencies [e1f2583]
- Updated dependencies [b8a9e5e]
- Updated dependencies [90e05a4]
- Updated dependencies [c8fb9d7]
- Updated dependencies [ced8414]
- Updated dependencies [8389c99]
- Updated dependencies [2854a2e]
- Updated dependencies [03c085c]
- Updated dependencies [28df136]
- Updated dependencies [74b3e69]
- Updated dependencies [d2ccfef]
- Updated dependencies [8a9d203]
- Updated dependencies [6b487b8]
- Updated dependencies [f0548e1]
- Updated dependencies [b0b2cc9]
- Updated dependencies [dc38250]
- Updated dependencies [5ba9ce9]
- Updated dependencies [666c4e6]
- Updated dependencies [c4993f3]
- Updated dependencies [fc3da91]
- Updated dependencies [49e0bd8]
- Updated dependencies [04fec10]
  - @memberjunction/generic-database-provider@6.2.0
  - @memberjunction/actions-bizapps-accounting@6.2.0
  - @memberjunction/core-entities@6.2.0
  - @memberjunction/ai-agents@6.2.0
  - @memberjunction/ai-prompts@6.2.0
  - @memberjunction/server@6.2.0
  - @memberjunction/testing-integration@6.2.0
  - @memberjunction/core-actions@6.2.0
  - @memberjunction/actions-base@6.2.0
  - @memberjunction/ai-elevenlabs@6.2.0
  - @memberjunction/ai-core-plus@6.2.0
  - @memberjunction/messaging-adapters@6.2.0
  - @memberjunction/actions@6.2.0
  - @memberjunction/ai-openai@6.2.0
  - @memberjunction/ai-anthropic@6.2.0
  - @memberjunction/ai-agent-manager@6.2.0
  - @memberjunction/search-engine@6.2.0
  - @memberjunction/action-runtime-host@6.2.0
  - @memberjunction/core-entities-server@6.2.0
  - @memberjunction/ai-engine-base@6.2.0
  - @memberjunction/task-graph@6.2.0
  - @memberjunction/core@6.2.0
  - @memberjunction/computer-use-engine@6.2.0
  - @memberjunction/ai-groq@6.2.0
  - @memberjunction/ai-heygen@6.2.0
  - @memberjunction/ai-vector-dupe@6.2.0
  - @memberjunction/content-autotagging@6.2.0
  - @memberjunction/ai-deepinfra@6.2.0
  - @memberjunction/ai-siliconflow@6.2.0
  - @memberjunction/ai-provider-bundle@6.2.0
  - @memberjunction/ai-gemini@6.2.0
  - @memberjunction/ai-reranker@6.2.0
  - @memberjunction/ai-agent-harness@6.2.0
  - @memberjunction/codegen-lib@6.2.0
  - @memberjunction/server-extensions-core@6.2.0
  - @memberjunction/actions-apollo@6.2.0
  - @memberjunction/archiving-engine@6.2.0
  - @memberjunction/archiving-action@6.2.0
  - @memberjunction/ai-vertex@6.2.0
  - @memberjunction/storage@6.2.0
  - @memberjunction/esignature@6.2.0
  - @memberjunction/web-search-engine@6.2.0
  - @memberjunction/ai-betty@6.2.0
  - @memberjunction/ai-vectors-memory@6.2.0
  - @memberjunction/tag-engine-base@6.2.0
  - @memberjunction/ai-bridge-livekit@6.2.0
  - @memberjunction/ai-bridge-server@6.2.0
  - @memberjunction/ai-bridge-teams@6.2.0
  - @memberjunction/communication-types@6.2.0
  - @memberjunction/communication-ms-graph@6.2.0
  - @memberjunction/scheduling-engine@6.2.0
  - @memberjunction/auth-providers@6.2.0
  - @memberjunction/ai-openrouter@6.2.0
  - @memberjunction/ai-cloudflare@6.2.0
  - @memberjunction/ai-systemone@6.2.0
  - @memberjunction/ai-cohere@6.2.0
  - @memberjunction/record-set-processor@6.2.0
  - @memberjunction/content-pipeline@6.2.0
  - @memberjunction/actions-content-autotag@6.2.0
  - @memberjunction/ai-vectors-pinecone@6.2.0
  - @memberjunction/ai-vectors-qdrant@6.2.0
  - @memberjunction/ai-vectors-pgvector@6.2.0
  - @memberjunction/rubrics@6.2.0
  - @memberjunction/remote-browser-server@6.2.0
  - @memberjunction/testing-engine@6.2.0
  - @memberjunction/feature-pipelines@6.2.0
  - @memberjunction/diagnostics@6.2.0
  - @memberjunction/diagnostics-server@6.2.0
  - @memberjunction/integration-engine@6.2.0
  - @memberjunction/dynamic-packages@6.2.0
  - @memberjunction/ai-local-embeddings@6.2.0
  - @memberjunction/ai-ollama@6.2.0
  - @memberjunction/encryption@6.2.0
  - @memberjunction/ai-recommendations-rex@6.2.0
  - @memberjunction/excel-addin-server@6.2.0
  - @memberjunction/work-queue-engine@6.2.0
  - @memberjunction/data-context-server@6.2.0
  - @memberjunction/entity-communications-base@6.2.0
  - @memberjunction/feature-pipelines-engine@6.2.0
  - @memberjunction/record-cloning@6.2.0
  - @memberjunction/templates@6.2.0
  - @memberjunction/actions-bizapps-formbuilders@6.2.0
  - @memberjunction/ai-bedrock@6.2.0
  - @memberjunction/ai-cerebras@6.2.0
  - @memberjunction/ai-inception@6.2.0
  - @memberjunction/ai-xai@6.2.0
  - @memberjunction/ai-blackforestlabs@6.2.0
  - @memberjunction/ai-bridge-ringcentral@6.2.0
  - @memberjunction/ai-bridge-twilio@6.2.0
  - @memberjunction/ai-bridge-vonage@6.2.0
  - @memberjunction/ai-lmstudio@6.2.0
  - @memberjunction/database-designer-core@6.2.0
  - @memberjunction/esignature-docusign@6.2.0
  - @memberjunction/esignature-dropboxsign@6.2.0
  - @memberjunction/esignature-pandadoc@6.2.0
  - @memberjunction/external-data-source-mongodb@6.2.0
  - @memberjunction/external-data-sources@6.2.0
  - @memberjunction/predictive-studio@6.2.0
  - @memberjunction/react-linter@6.2.0
  - @memberjunction/actions-peopledatalabs@6.2.0
  - @memberjunction/ai-azure@6.2.0
  - @memberjunction/ai-betty-bot@6.2.0
  - @memberjunction/ai-fireworks@6.2.0
  - @memberjunction/ai-mistral@6.2.0
  - @memberjunction/ai-assemblyai@6.2.0
  - @memberjunction/ai-inworld@6.2.0
  - @memberjunction/ai-huggingface@6.2.0
  - @memberjunction/record-cloning-base@6.2.0
  - @memberjunction/rubrics-base@6.2.0
  - @memberjunction/ai-form-builder@6.2.0
  - @memberjunction/geo-core@6.2.0
  - @memberjunction/record-comparison@6.2.0
  - @memberjunction/database-designer-actions@6.2.0
  - @memberjunction/external-data-source-databricks@6.2.0
  - @memberjunction/external-data-source-mysql@6.2.0
  - @memberjunction/external-data-source-oracle@6.2.0
  - @memberjunction/external-data-source-postgres@6.2.0
  - @memberjunction/external-data-source-snowflake@6.2.0
  - @memberjunction/external-data-source-sqlserver@6.2.0
  - @memberjunction/scheduling-actions@6.2.0
  - @memberjunction/ai-vectors-memory-server@6.2.0
  - @memberjunction/video-studio@6.2.0
  - @memberjunction/work-queue-server@6.2.0
  - @memberjunction/work-queue-samples@6.2.0
  - @memberjunction/ai-segmentation@6.2.0
  - @memberjunction/actions-bizapps-crm@6.2.0
  - @memberjunction/actions-bizapps-lms@6.2.0
  - @memberjunction/actions-bizapps-social@6.2.0
  - @memberjunction/communication-sendgrid@6.2.0
  - @memberjunction/doc-utils@6.2.0
  - @memberjunction/integration-actions@6.2.0
  - @memberjunction/queue@6.2.0
  - @memberjunction/scheduling-engine-base@6.2.0
  - @memberjunction/ai-llamacpp@6.2.0
  - @memberjunction/ai-minimax@6.2.0
  - @memberjunction/ai-zhipu@6.2.0
  - @memberjunction/remote-browser-selfhost@6.2.0
  - @memberjunction/ai-vectors-sqlserver@6.2.0

## 6.2.0-edge.8

### Minor Changes

- 59e32e0: Add Diagnostic Bundles: scoped diagnostic sessions that capture server logs, SQL and traces and client logs, network, telemetry and breadcrumbs; a two-stage scrubber; the `.mjdiag` archive format with structural verification; X25519 + AES-256-GCM envelope encryption; an MJAPI intake endpoint with quarantine-then-promote storage; automated findings; and CLI and Explorer surfaces. Adds the diagnostic session, chunk and bundle tables and their metadata. Adds the `MJ: Diagnostic Sender Registrations` table: a sender enrols once with a one-time registration code, then signs every intake request with `MJDiag-Ed25519`, so the intake endpoint reads no API key. Adds the `Diagnostics.IssueSenderRegistrationCode` and `Diagnostics.EnrolSender` remote operations and the `Diagnostics Sender Key` and `Diagnostics Intake Key` credential types. Adds `SanitizeForLog` to `@memberjunction/global`. `BaseServerMiddleware.Initialize` and `ConfigureExpressApp` now receive an optional `ServerMiddlewareContext` that carries the server's `ApiRoute` builder. The Slack messaging extension and the component-registry auth example log request values on one line. `Diagnostics.RevokeSender` and `Diagnostics.ReactivateSender` revoke and reactivate a sender; a direct save of a sender registration needs `Diagnostics: Manage Intake` and cannot change its status, key, code or timestamp fields. The `MJ: Diagnostic Sender Registrations` form has **Revoke** and **Reactivate** toolbar buttons that call these operations. `FormToolbarActionLifecycleContext` in `@memberjunction/ng-base-forms` gains an optional `Injector` (the form container's injector), so a toolbar action can resolve Angular services such as `MJConfirmService`. `BaseFormComponent.RefreshRecord` accepts an optional `{ ShowSuccessNotification: false }` that skips the "Record refreshed" notification. The intake routes and `POST /enroll` answer 503 when the registration lookup fails. Adds the `Diagnostics.External.AllowUnscrubbedSend` setting: a bundle sent to an external collector must be built with literal scrubbing unless it is `true`. `Diagnostics.GetMySessionStatus` returns `CaptureEnabled` and `RequireLiteralScrubbing`. Diagnostics access comes only from the `Diagnostics: *` authorizations (directly or through a parent authorization) or the Owner user type. The `GetServerTelemetry*` queries in MJServer's `TelemetryResolver` now need Owner privileges or the `Diagnostics: Run Sessions` authorization. `WithoutDiagnosticCapture` in `@memberjunction/core` suppresses capture only in the current async context when a context provider is registered. `GraphQLDataProvider.ClearClientCache` also deletes the `MJ_Diagnostics` IndexedDB database. `mj diag` reads the private key from `--private-key-file` or `MJ_DIAG_PRIVATE_KEY`. MJServer logs only the user ID for a verified token.
- e69634e: Add interactive architecture diagrams. `@memberjunction/ai-diagrams` validates an MJ Diagram spec (workflow, lifecycle, sequence, dataflow), renders a self-contained SVG whose colors come from `--mj-*` design tokens, and mounts a click-to-inspect viewer with path tracing. New CoreActions `Render Architecture Diagram` and `Get Architecture Diagram Reference`, with `Data Visualization` skill and `Research Report Writer` agent metadata. `@memberjunction/ng-markdown` upgrades embedded diagrams in place, and the `@memberjunction/ng-artifacts` SVG viewer shows every SVG artifact sanitized with `MarkdownService.SanitizeHtml` and inside a shadow root, so the artifact's own CSS stays in the preview. The viewer's `SafeSvgContent` property is removed.
- 539dfe3: Add Semantic Graph substrate (`MJ: Graph Types`, `MJ: Graph Concept Types`, `MJ: Graph Authority Tiers`, `MJ: Graphs`, `MJ: Graph Concepts`, `MJ: Graph Edge Types`, `MJ: Graph Edge Type Endpoints`, `MJ: Graph Edge Providers`, `MJ: Graph Edges`, and `ContentSource.GraphID`), Content Pipeline `GraphStage` with `EntityGraphOverlayStore` and `DeterministicConceptSynthesizer`, deterministic `TaskGraph` DAG similarity & workflow health telemetry in `@memberjunction/ai-core-plus`, and Semantic Graph & Canon Explorer UI in `@memberjunction/ng-graph-view` and `@memberjunction/ng-dashboards`.

### Patch Changes

- 6849b00: Conversation folders (`MJ: Projects`) get a three-tier permission model: Private (the default for new folders, owner only), Shared (granted to users or roles through `MJ: Resource Permissions` with the new `Projects` resource type) and Public (`OwnerUserID` null). A conversation in a Shared or Public folder is listed for the people the folder is shared with, at the folder's level (View for a Public folder), only when its owner opts in with `inheritFolderAccess: true` in `AdditionalData`; by default it stays visible only to its owner and the people it is shared with. Each folder is shared on its own: a subfolder does not inherit its parent's grants, the same rule the server's read filter applies.

  Only a conversation's owner can move it to another folder, change its owner, or change whether it inherits its folder's access; `MJConversationEntityServer` refuses anyone else, and the list and chat header ask before moving an inheriting conversation into a Shared or Public folder. Only a folder's owner can change its owner or parent, including making it Public; the new `MJProjectEntityServer` refuses anyone else, and nobody can claim a Public folder. `MJ: Projects` updates always baseline on the stored row, so the owner check holds even if a host turns off record-change tracking for folders. Nobody, the server included, can move a folder into itself or one of its subfolders. The server saves `AdditionalData` as compact JSON and refuses a value the list's SQL filter and the parser would read differently, so they agree on whether a conversation inherits. Both checks exempt the server itself and the system user, so agent runs as the system user (for example a widget agent using an update-record action) can still move or change these. The upgrade migration backfills `OwnerUserID` on legacy folders (the folder's creator first), so they do not all become Public, and widens the UI role's read filter on `MJ: Projects` to folders shared with the user or their roles. It leaves conversations alone: inheritance is off until an owner turns it on, so none becomes visible to anyone who could not see it before.

  Folder sharing decides which conversations appear in a person's list. It is not a read boundary on its own: core ships no UI-role row-level security on `MJ: Conversations` or `MJ: Conversation Details`, so a host that needs hard read isolation must supply that RLS.

- Updated dependencies [88cdaf3]
- Updated dependencies [6c36fb6]
- Updated dependencies [9cb815b]
- Updated dependencies [d2db108]
- Updated dependencies [c671f85]
- Updated dependencies [6849b00]
- Updated dependencies [59e32e0]
- Updated dependencies [5ba2565]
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
- Updated dependencies [365e3a1]
- Updated dependencies [db1528d]
- Updated dependencies [373b180]
- Updated dependencies [539dfe3]
- Updated dependencies [9b38349]
- Updated dependencies [ac18db8]
- Updated dependencies [90e05a4]
  - @memberjunction/server@6.2.0-edge.8
  - @memberjunction/core@6.2.0-edge.8
  - @memberjunction/core-entities@6.2.0-edge.8
  - @memberjunction/core-entities-server@6.2.0-edge.8
  - @memberjunction/storage@6.2.0-edge.8
  - @memberjunction/esignature@6.2.0-edge.8
  - @memberjunction/web-search-engine@6.2.0-edge.8
  - @memberjunction/diagnostics@6.2.0-edge.8
  - @memberjunction/diagnostics-server@6.2.0-edge.8
  - @memberjunction/generic-database-provider@6.2.0-edge.8
  - @memberjunction/messaging-adapters@6.2.0-edge.8
  - @memberjunction/actions-base@6.2.0-edge.8
  - @memberjunction/actions@6.2.0-edge.8
  - @memberjunction/core-actions@6.2.0-edge.8
  - @memberjunction/ai-core-plus@6.2.0-edge.8
  - @memberjunction/ai-agents@6.2.0-edge.8
  - @memberjunction/content-autotagging@6.2.0-edge.8
  - @memberjunction/actions-bizapps-formbuilders@6.2.0-edge.8
  - @memberjunction/integration-engine@6.2.0-edge.8
  - @memberjunction/search-engine@6.2.0-edge.8
  - @memberjunction/tag-engine-base@6.2.0-edge.8
  - @memberjunction/testing-engine@6.2.0-edge.8
  - @memberjunction/ai-prompts@6.2.0-edge.8
  - @memberjunction/content-pipeline@6.2.0-edge.8
  - @memberjunction/codegen-lib@6.2.0-edge.8
  - @memberjunction/ai-agent-harness@6.2.0-edge.8
  - @memberjunction/ai-agent-manager@6.2.0-edge.8
  - @memberjunction/ai-engine-base@6.2.0-edge.8
  - @memberjunction/database-designer-actions@6.2.0-edge.8
  - @memberjunction/database-designer-core@6.2.0-edge.8
  - @memberjunction/ai-form-builder@6.2.0-edge.8
  - @memberjunction/feature-pipelines@6.2.0-edge.8
  - @memberjunction/feature-pipelines-engine@6.2.0-edge.8
  - @memberjunction/computer-use-engine@6.2.0-edge.8
  - @memberjunction/predictive-studio@6.2.0-edge.8
  - @memberjunction/ai-recommendations-rex@6.2.0-edge.8
  - @memberjunction/ai-bridge-livekit@6.2.0-edge.8
  - @memberjunction/ai-bridge-ringcentral@6.2.0-edge.8
  - @memberjunction/ai-bridge-teams@6.2.0-edge.8
  - @memberjunction/ai-bridge-twilio@6.2.0-edge.8
  - @memberjunction/ai-bridge-vonage@6.2.0-edge.8
  - @memberjunction/ai-bridge-server@6.2.0-edge.8
  - @memberjunction/remote-browser-selfhost@6.2.0-edge.8
  - @memberjunction/remote-browser-server@6.2.0-edge.8
  - @memberjunction/ai-reranker@6.2.0-edge.8
  - @memberjunction/ai-segmentation@6.2.0-edge.8
  - @memberjunction/ai-vector-dupe@6.2.0-edge.8
  - @memberjunction/ai-vectors-memory@6.2.0-edge.8
  - @memberjunction/ai-vectors-memory-server@6.2.0-edge.8
  - @memberjunction/ai-vectors-pinecone@6.2.0-edge.8
  - @memberjunction/ai-vectors-qdrant@6.2.0-edge.8
  - @memberjunction/ai-vectors-sqlserver@6.2.0-edge.8
  - @memberjunction/ai-vectors-pgvector@6.2.0-edge.8
  - @memberjunction/video-studio@6.2.0-edge.8
  - @memberjunction/actions-apollo@6.2.0-edge.8
  - @memberjunction/actions-bizapps-accounting@6.2.0-edge.8
  - @memberjunction/actions-bizapps-crm@6.2.0-edge.8
  - @memberjunction/actions-bizapps-lms@6.2.0-edge.8
  - @memberjunction/actions-bizapps-social@6.2.0-edge.8
  - @memberjunction/actions-content-autotag@6.2.0-edge.8
  - @memberjunction/actions-peopledatalabs@6.2.0-edge.8
  - @memberjunction/action-runtime-host@6.2.0-edge.8
  - @memberjunction/archiving-action@6.2.0-edge.8
  - @memberjunction/archiving-engine@6.2.0-edge.8
  - @memberjunction/auth-providers@6.2.0-edge.8
  - @memberjunction/communication-types@6.2.0-edge.8
  - @memberjunction/entity-communications-base@6.2.0-edge.8
  - @memberjunction/communication-ms-graph@6.2.0-edge.8
  - @memberjunction/communication-sendgrid@6.2.0-edge.8
  - @memberjunction/doc-utils@6.2.0-edge.8
  - @memberjunction/encryption@6.2.0-edge.8
  - @memberjunction/external-data-sources@6.2.0-edge.8
  - @memberjunction/external-data-source-databricks@6.2.0-edge.8
  - @memberjunction/external-data-source-mongodb@6.2.0-edge.8
  - @memberjunction/external-data-source-mysql@6.2.0-edge.8
  - @memberjunction/external-data-source-oracle@6.2.0-edge.8
  - @memberjunction/external-data-source-postgres@6.2.0-edge.8
  - @memberjunction/external-data-source-sqlserver@6.2.0-edge.8
  - @memberjunction/external-data-source-snowflake@6.2.0-edge.8
  - @memberjunction/integration-actions@6.2.0-edge.8
  - @memberjunction/data-context-server@6.2.0-edge.8
  - @memberjunction/queue@6.2.0-edge.8
  - @memberjunction/excel-addin-server@6.2.0-edge.8
  - @memberjunction/react-linter@6.2.0-edge.8
  - @memberjunction/record-cloning-base@6.2.0-edge.8
  - @memberjunction/record-cloning@6.2.0-edge.8
  - @memberjunction/record-comparison@6.2.0-edge.8
  - @memberjunction/record-set-processor@6.2.0-edge.8
  - @memberjunction/rubrics-base@6.2.0-edge.8
  - @memberjunction/rubrics@6.2.0-edge.8
  - @memberjunction/scheduling-actions@6.2.0-edge.8
  - @memberjunction/scheduling-engine-base@6.2.0-edge.8
  - @memberjunction/scheduling-engine@6.2.0-edge.8
  - @memberjunction/server-extensions-core@6.2.0-edge.8
  - @memberjunction/task-graph@6.2.0-edge.8
  - @memberjunction/templates@6.2.0-edge.8
  - @memberjunction/testing-integration@6.2.0-edge.8
  - @memberjunction/work-queue-engine@6.2.0-edge.8
  - @memberjunction/work-queue-samples@6.2.0-edge.8
  - @memberjunction/work-queue-server@6.2.0-edge.8
  - @memberjunction/geo-core@6.2.0-edge.8
  - @memberjunction/esignature-docusign@6.2.0-edge.8
  - @memberjunction/esignature-dropboxsign@6.2.0-edge.8
  - @memberjunction/esignature-pandadoc@6.2.0-edge.8
  - @memberjunction/ai-anthropic@6.2.0-edge.8
  - @memberjunction/ai-assemblyai@6.2.0-edge.8
  - @memberjunction/ai-azure@6.2.0-edge.8
  - @memberjunction/ai-bedrock@6.2.0-edge.8
  - @memberjunction/ai-betty@6.2.0-edge.8
  - @memberjunction/ai-betty-bot@6.2.0-edge.8
  - @memberjunction/ai-blackforestlabs@6.2.0-edge.8
  - @memberjunction/ai-provider-bundle@6.2.0-edge.8
  - @memberjunction/ai-cerebras@6.2.0-edge.8
  - @memberjunction/ai-cloudflare@6.2.0-edge.8
  - @memberjunction/ai-cohere@6.2.0-edge.8
  - @memberjunction/ai-deepinfra@6.2.0-edge.8
  - @memberjunction/ai-elevenlabs@6.2.0-edge.8
  - @memberjunction/ai-fireworks@6.2.0-edge.8
  - @memberjunction/ai-gemini@6.2.0-edge.8
  - @memberjunction/ai-groq@6.2.0-edge.8
  - @memberjunction/ai-heygen@6.2.0-edge.8
  - @memberjunction/ai-huggingface@6.2.0-edge.8
  - @memberjunction/ai-inception@6.2.0-edge.8
  - @memberjunction/ai-inworld@6.2.0-edge.8
  - @memberjunction/ai-lmstudio@6.2.0-edge.8
  - @memberjunction/ai-llamacpp@6.2.0-edge.8
  - @memberjunction/ai-local-embeddings@6.2.0-edge.8
  - @memberjunction/ai-minimax@6.2.0-edge.8
  - @memberjunction/ai-mistral@6.2.0-edge.8
  - @memberjunction/ai-ollama@6.2.0-edge.8
  - @memberjunction/ai-openai@6.2.0-edge.8
  - @memberjunction/ai-openrouter@6.2.0-edge.8
  - @memberjunction/ai-siliconflow@6.2.0-edge.8
  - @memberjunction/ai-systemone@6.2.0-edge.8
  - @memberjunction/ai-vertex@6.2.0-edge.8
  - @memberjunction/ai-zhipu@6.2.0-edge.8
  - @memberjunction/ai-xai@6.2.0-edge.8
  - @memberjunction/dynamic-packages@6.2.0-edge.8

## 6.2.0-edge.7

### Minor Changes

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

- b0b2cc9: Add Video Studio (`@memberjunction/video-studio-core`, `@memberjunction/video-studio`, `@memberjunction/video-studio-render-worker`), including the Video Studio orchestrator agent and its Pre-Production, Render, Critic, and Repair stages, deterministic G1–G6 quality gates and rubric scoring, optional spoken voiceover narration (`VideoNarrationSpec.Enabled`) with automatic `<audio>` track injection in `BuildRenderBundle`, the isolated HyperFrames render worker and `LocalWorker`, `Remote`, and `Docker` render drivers, the Video Studio application (`Productions`, `Brand Kits`, `Archetypes`) with a built-in `ng-conversations` right-side slide-in copilot pinned to the Video Studio agent, the `Video Production` artifact type and viewer plugin, the `Produce Video` action, and the `VideoStudio.SetupHealth` remote operation and setup health card. Add general `MJ: Brand Kits` (`@memberjunction/ng-brand-kits`) for shared palette, typography, logo, voice, and generation policy management. The Video Studio pages share one right-side slide-in (chat from the first open, the brief above the composer, Iterate on the same conversation), pages can hide the floating chat bubble with `SuppressChatOverlay` in their agent context, and `@memberjunction/ng-brand-kits` adds a brand kit creator with a live preview. Add video generation (`BaseVideoGenerator`, `AIVideoRunner`, the Black Forest Labs FLUX 3 video driver, the `Generate Video` action, and `Per Second` pricing unit support), pre-call generation spend-cap enforcement, and FLUX.2 Pro endpoint, polling, and reported-cost recording fixes. Generated assets are always disclosed in the viewer, inline preview, review notes, and manifest provenance, never stand in for data or `NeverInvent` items, and any integrity criterion failure or synthetic person violation blocks delivery even when repair rounds are exhausted.

  Add the `Consult` sub-agent chat-handling channel (`AIAgent.ChatHandlingOption`, `AIAgent.MaxSubAgentConsultRounds`, `AIAgentRelationship.ChatHandlingOption`), caller-chosen sub-agent configuration presets (`AIAgentRelationship.ConfigurationPresetID`), sub-agent consultation and `resumeRunId` resumption across child, related, parallel, and native sub-agent paths, and root escalation to `MJ: AI Agent Requests` when consult rounds are exhausted. Add peer-to-peer Sage transfers (`Handoff` step type, inline `mj-agent-handoff-card`, conversation ownership chrome, and `FollowHandoffs` messaging-adapter support). `SaveAgentRunMedia` now persists `FileID` on `MJ: AI Agent Run Medias` rows, the artifact viewer registers dedicated Video and Audio plugins, and `AgentScheduledJobDriver` forwards `ConfigurationID` when starting scheduled agent runs.

  Task graphs opted in through agent metadata (`enableTaskGraphs`) now run through `LoopAgentType` with merged prompt parameters and parent hierarchy cycle guards. Explicit `@Sage` mentions or clicking Return to Sage ends specialist agent continuity in every conversation. Follow-up messages to a continued specialist agent resolve that agent's own configuration preset rather than forwarding the conversation manager's preset. Typing a reply in the conversation thread resumes an open sub-agent consult escalated to the user, matching the requests dashboard flow. `ChatHandlingOption = 'Retry'` re-prompts the loop and returns a sub-agent's question to the parent as a result rather than ending the run, capped by the unproductive-retry limit. Claude Opus 5.5, Claude Fable 5.1, Claude Sonnet 5.5, and Gemini 3.8 Flash now declare Image and File (and Gemini also Audio and Video) input modalities; Computer Use auto-select now picks Claude Opus 5.5 or Claude Fable 5.1 instead of the text-only fallback, which can change that feature's cost, and chat file attachments turn on for agents using these models. Also harden regex parsing in `@memberjunction/ai-form-builder` and `@memberjunction/database-designer-core` against polynomial backtracking (ReDoS).

  The Video Studio render worker requires Node >= 22 and system `ffmpeg` on `PATH`; the `Docker` render driver is recommended for production deployments.

### Patch Changes

- 555a3f3: Add the Excel add-in's first release: a unified **Export ▾** toolbar menu across entity grids (both `(Default)` entity views and saved views) and query results grids offers **Open in Excel** alongside snapshot export, downloading a connected workbook that holds no rows and fills, in Excel, with what the person who opens it can see. Inside Excel, the MemberJunction task pane supports connecting to any MemberJunction server (via Office Dialog sign-in or external-browser encrypted connection-code handoff), browsing Applications, Entities, Saved Views, and Query Categories/Saved Queries with parameters directly from any workbook, and managing/refreshing all connected worksheets. New packages `@memberjunction/excel-addin` (workbook contract, typed `ExcelAddin.*` Remote Operations, encrypted sign-in handoff, the add-in pane) and `@memberjunction/excel-addin-server` (a Server Extension that serves the add-in and a per-host manifest, plus the operations' server bodies). Excel signs in through Explorer's new `office/connect` page, which Explorer renders on its own like the OAuth callback, and holds a per-user API key scoped to `view:run` and `query:run`. Off until a host configures the `ExcelAddinServerExtension`; see `guides/EXCEL_ADDIN_GUIDE.md`.
- 8992d9d: Regenerate the server class-registration manifests so `ServerBootstrap` imports `AutotagUpload` (`@memberjunction/content-autotagging`), which `@RegisterClass` declares but the committed manifest was missing; `next`'s Build failed the manifest freshness gate on every merge without it. Renumber the Chief of Staff integration test from IT138 to IT157, since IT138 was already the Query Extraction test and the suite-sequencing check requires each IT number to belong to one bundle.
- Updated dependencies [2d46d11]
- Updated dependencies [54f6563]
- Updated dependencies [1419ba7]
- Updated dependencies [305c429]
- Updated dependencies [c93c0f8]
- Updated dependencies [ecf36eb]
- Updated dependencies [4bf741c]
- Updated dependencies [1de408c]
- Updated dependencies [1515a51]
- Updated dependencies [e8b240f]
- Updated dependencies [971e7de]
- Updated dependencies [91cba84]
- Updated dependencies [8e10354]
- Updated dependencies [a6a4656]
- Updated dependencies [3db39aa]
- Updated dependencies [f938b65]
- Updated dependencies [9ec7306]
- Updated dependencies [8f370b3]
- Updated dependencies [e3e5892]
- Updated dependencies [c8c48e1]
- Updated dependencies [9d6f675]
- Updated dependencies [3bace5a]
- Updated dependencies [b1a656b]
- Updated dependencies [953086f]
- Updated dependencies [da1a46f]
- Updated dependencies [f4cd5fb]
- Updated dependencies [794660a]
- Updated dependencies [555a3f3]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [d6b39c4]
- Updated dependencies [f65fec7]
- Updated dependencies [0b7aed4]
- Updated dependencies [0fb3649]
- Updated dependencies [896334a]
- Updated dependencies [d659bb2]
- Updated dependencies [2c38278]
- Updated dependencies [ccfd553]
- Updated dependencies [b054fe5]
- Updated dependencies [f53d786]
- Updated dependencies [4c0eaec]
- Updated dependencies [bc0503a]
- Updated dependencies [5fe21e5]
- Updated dependencies [bbca6b6]
- Updated dependencies [9202afc]
- Updated dependencies [6779eed]
- Updated dependencies [0b406e8]
- Updated dependencies [f34cbef]
- Updated dependencies [c018cb9]
- Updated dependencies [5e55474]
- Updated dependencies [97ad55e]
- Updated dependencies [397ae9a]
- Updated dependencies [40308bf]
- Updated dependencies [cf6aee6]
- Updated dependencies [6e43622]
- Updated dependencies [89a5b59]
- Updated dependencies [38099f7]
- Updated dependencies [d7e95b9]
- Updated dependencies [efbe5f5]
- Updated dependencies [6b0de38]
- Updated dependencies [4ef13d6]
- Updated dependencies [8b90b41]
- Updated dependencies [509d2aa]
- Updated dependencies [14c7719]
- Updated dependencies [fe03f54]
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
- Updated dependencies [f0548e1]
- Updated dependencies [b0b2cc9]
  - @memberjunction/actions-bizapps-accounting@6.2.0-edge.7
  - @memberjunction/ai-agents@6.2.0-edge.7
  - @memberjunction/core-actions@6.2.0-edge.7
  - @memberjunction/actions@6.2.0-edge.7
  - @memberjunction/ai-openai@6.2.0-edge.7
  - @memberjunction/ai-anthropic@6.2.0-edge.7
  - @memberjunction/actions-base@6.2.0-edge.7
  - @memberjunction/ai-core-plus@6.2.0-edge.7
  - @memberjunction/search-engine@6.2.0-edge.7
  - @memberjunction/action-runtime-host@6.2.0-edge.7
  - @memberjunction/core-entities-server@6.2.0-edge.7
  - @memberjunction/server@6.2.0-edge.7
  - @memberjunction/core-entities@6.2.0-edge.7
  - @memberjunction/generic-database-provider@6.2.0-edge.7
  - @memberjunction/codegen-lib@6.2.0-edge.7
  - @memberjunction/ai-cohere@6.2.0-edge.7
  - @memberjunction/ai-reranker@6.2.0-edge.7
  - @memberjunction/computer-use-engine@6.2.0-edge.7
  - @memberjunction/core@6.2.0-edge.7
  - @memberjunction/content-pipeline@6.2.0-edge.7
  - @memberjunction/content-autotagging@6.2.0-edge.7
  - @memberjunction/remote-browser-server@6.2.0-edge.7
  - @memberjunction/scheduling-engine@6.2.0-edge.7
  - @memberjunction/ai-engine-base@6.2.0-edge.7
  - @memberjunction/integration-engine@6.2.0-edge.7
  - @memberjunction/excel-addin-server@6.2.0-edge.7
  - @memberjunction/server-extensions-core@6.2.0-edge.7
  - @memberjunction/task-graph@6.2.0-edge.7
  - @memberjunction/work-queue-engine@6.2.0-edge.7
  - @memberjunction/ai-gemini@6.2.0-edge.7
  - @memberjunction/testing-integration@6.2.0-edge.7
  - @memberjunction/ai-local-embeddings@6.2.0-edge.7
  - @memberjunction/ai-bedrock@6.2.0-edge.7
  - @memberjunction/ai-prompts@6.2.0-edge.7
  - @memberjunction/testing-engine@6.2.0-edge.7
  - @memberjunction/ai-xai@6.2.0-edge.7
  - @memberjunction/ai-vectors-pinecone@6.2.0-edge.7
  - @memberjunction/react-linter@6.2.0-edge.7
  - @memberjunction/ai-vertex@6.2.0-edge.7
  - @memberjunction/ai-elevenlabs@6.2.0-edge.7
  - @memberjunction/ai-huggingface@6.2.0-edge.7
  - @memberjunction/ai-assemblyai@6.2.0-edge.7
  - @memberjunction/ai-inworld@6.2.0-edge.7
  - @memberjunction/ai-provider-bundle@6.2.0-edge.7
  - @memberjunction/ai-agent-harness@6.2.0-edge.7
  - @memberjunction/ai-bridge-server@6.2.0-edge.7
  - @memberjunction/ai-form-builder@6.2.0-edge.7
  - @memberjunction/ai-vector-dupe@6.2.0-edge.7
  - @memberjunction/ai-vectors-memory@6.2.0-edge.7
  - @memberjunction/encryption@6.2.0-edge.7
  - @memberjunction/esignature@6.2.0-edge.7
  - @memberjunction/feature-pipelines@6.2.0-edge.7
  - @memberjunction/feature-pipelines-engine@6.2.0-edge.7
  - @memberjunction/geo-core@6.2.0-edge.7
  - @memberjunction/messaging-adapters@6.2.0-edge.7
  - @memberjunction/predictive-studio@6.2.0-edge.7
  - @memberjunction/record-cloning@6.2.0-edge.7
  - @memberjunction/record-comparison@6.2.0-edge.7
  - @memberjunction/record-set-processor@6.2.0-edge.7
  - @memberjunction/rubrics@6.2.0-edge.7
  - @memberjunction/tag-engine-base@6.2.0-edge.7
  - @memberjunction/templates@6.2.0-edge.7
  - @memberjunction/external-data-source-databricks@6.2.0-edge.7
  - @memberjunction/external-data-source-mysql@6.2.0-edge.7
  - @memberjunction/external-data-source-oracle@6.2.0-edge.7
  - @memberjunction/external-data-source-postgres@6.2.0-edge.7
  - @memberjunction/external-data-source-snowflake@6.2.0-edge.7
  - @memberjunction/external-data-source-sqlserver@6.2.0-edge.7
  - @memberjunction/external-data-sources@6.2.0-edge.7
  - @memberjunction/ai-bridge-ringcentral@6.2.0-edge.7
  - @memberjunction/video-studio@6.2.0-edge.7
  - @memberjunction/ai-agent-manager@6.2.0-edge.7
  - @memberjunction/ai-blackforestlabs@6.2.0-edge.7
  - @memberjunction/database-designer-core@6.2.0-edge.7
  - @memberjunction/actions-content-autotag@6.2.0-edge.7
  - @memberjunction/database-designer-actions@6.2.0-edge.7
  - @memberjunction/actions-apollo@6.2.0-edge.7
  - @memberjunction/actions-bizapps-crm@6.2.0-edge.7
  - @memberjunction/actions-bizapps-formbuilders@6.2.0-edge.7
  - @memberjunction/actions-bizapps-lms@6.2.0-edge.7
  - @memberjunction/actions-bizapps-social@6.2.0-edge.7
  - @memberjunction/actions-peopledatalabs@6.2.0-edge.7
  - @memberjunction/archiving-action@6.2.0-edge.7
  - @memberjunction/integration-actions@6.2.0-edge.7
  - @memberjunction/scheduling-actions@6.2.0-edge.7
  - @memberjunction/ai-deepinfra@6.2.0-edge.7
  - @memberjunction/ai-inception@6.2.0-edge.7
  - @memberjunction/ai-llamacpp@6.2.0-edge.7
  - @memberjunction/ai-minimax@6.2.0-edge.7
  - @memberjunction/ai-openrouter@6.2.0-edge.7
  - @memberjunction/ai-siliconflow@6.2.0-edge.7
  - @memberjunction/ai-zhipu@6.2.0-edge.7
  - @memberjunction/ai-segmentation@6.2.0-edge.7
  - @memberjunction/ai-azure@6.2.0-edge.7
  - @memberjunction/ai-betty@6.2.0-edge.7
  - @memberjunction/ai-betty-bot@6.2.0-edge.7
  - @memberjunction/ai-cerebras@6.2.0-edge.7
  - @memberjunction/ai-cloudflare@6.2.0-edge.7
  - @memberjunction/ai-fireworks@6.2.0-edge.7
  - @memberjunction/ai-groq@6.2.0-edge.7
  - @memberjunction/ai-heygen@6.2.0-edge.7
  - @memberjunction/ai-lmstudio@6.2.0-edge.7
  - @memberjunction/ai-mistral@6.2.0-edge.7
  - @memberjunction/ai-ollama@6.2.0-edge.7
  - @memberjunction/ai-recommendations-rex@6.2.0-edge.7
  - @memberjunction/ai-systemone@6.2.0-edge.7
  - @memberjunction/ai-bridge-livekit@6.2.0-edge.7
  - @memberjunction/ai-bridge-teams@6.2.0-edge.7
  - @memberjunction/ai-bridge-twilio@6.2.0-edge.7
  - @memberjunction/ai-bridge-vonage@6.2.0-edge.7
  - @memberjunction/remote-browser-selfhost@6.2.0-edge.7
  - @memberjunction/ai-vectors-memory-server@6.2.0-edge.7
  - @memberjunction/ai-vectors-qdrant@6.2.0-edge.7
  - @memberjunction/ai-vectors-sqlserver@6.2.0-edge.7
  - @memberjunction/ai-vectors-pgvector@6.2.0-edge.7
  - @memberjunction/archiving-engine@6.2.0-edge.7
  - @memberjunction/auth-providers@6.2.0-edge.7
  - @memberjunction/communication-types@6.2.0-edge.7
  - @memberjunction/entity-communications-base@6.2.0-edge.7
  - @memberjunction/communication-ms-graph@6.2.0-edge.7
  - @memberjunction/communication-sendgrid@6.2.0-edge.7
  - @memberjunction/doc-utils@6.2.0-edge.7
  - @memberjunction/external-data-source-mongodb@6.2.0-edge.7
  - @memberjunction/data-context-server@6.2.0-edge.7
  - @memberjunction/queue@6.2.0-edge.7
  - @memberjunction/storage@6.2.0-edge.7
  - @memberjunction/record-cloning-base@6.2.0-edge.7
  - @memberjunction/rubrics-base@6.2.0-edge.7
  - @memberjunction/scheduling-engine-base@6.2.0-edge.7
  - @memberjunction/web-search-engine@6.2.0-edge.7
  - @memberjunction/work-queue-samples@6.2.0-edge.7
  - @memberjunction/work-queue-server@6.2.0-edge.7
  - @memberjunction/esignature-docusign@6.2.0-edge.7
  - @memberjunction/esignature-dropboxsign@6.2.0-edge.7
  - @memberjunction/esignature-pandadoc@6.2.0-edge.7
  - @memberjunction/dynamic-packages@6.2.0-edge.7

## 6.2.0-edge.6

### Minor Changes

- cc41d33: Chief of Staff Phase 2: Executive Cockpit, event-driven agent wakes, and a per-user OAuth prototype.
  - **Executive Cockpit (`ChiefOfStaffDashboardComponent`, `@memberjunction/ng-dashboards`).** A new Explorer surface registered as `ChiefOfStaffDashboard` with four tabs: an overview of counts, Priorities & OKRs built from `MJ_BizApps_Tasks: Tasks` when that OpenApp is installed, Approvals & Wakes (one-click Approve/Reject on pending `MJ: AI Agent Requests`, Wake Now / pause / resume on `MJ: User Routines` of type `AgentWake`), and a Governance tab that edits the user's `MJ: AI Agent User Policies` row. Tab, health filter and search round-trip through query params. The cockpit publishes read-only agent context and navigation tools; approvals, policy saves, wakes and task edits are deliberately not exposed to the agent. Metadata adds an opt-in `Chief of Staff` application whose only nav item is the cockpit.
  - **Event-driven agent wakes (`AgentWakeTriggerService`, `@memberjunction/ai-agents`).** When an action-created `MJ: AI Agent Requests` row moves from `Requested` to `Approved`, `Rejected` or `Responded`, or a new inter-agent request is created, `MJAIAgentRequestEntityServer.Save()` upserts a one-shot `AgentWake` routine with the resolved request in `resumeState`, so the owning user's agent runs on the dispatcher's next sweep instead of waiting for its cron. A routing method for inbound utility-mailbox email is included but has no ingestion caller yet.
  - **Per-user OAuth 2.0 (3LO) prototype (`CommunicationUserOAuthService`, `@memberjunction/core-actions`; `@memberjunction/credentials`).** PKCE S256 authorization flow with four enterprise gates (admin opt-in, allowed email domains, allowed tenant IDs, strict principal match) and owner-bound credential storage: `CredentialEngine.StoreUserDelegatedCredential` / `GetUserDelegatedCredential` / `RevokeUserDelegatedCredential`, with `CredentialOwnerMismatchError` thrown when a delegated credential is resolved by a different user. Off by default: the administrator gates (`AllowUserDelegatedOAuth`, `AllowedEmailDomains`, `AllowedOAuthTenantIDs`) live on `MJ: Communication Providers` and credentials are stored through `CredentialEngine`; there are no API routes or token transport implementation yet, and no communication provider consumes the stored token.
  - **Chief of Staff actions.** Approval requests created by the calendar/email, inter-agent and outbound-call actions now carry the `Approval` request type. The agent prompt template and action descriptions name the BizApps entities correctly (`MJ_BizApps_Tasks: Tasks`, `MJ_BizApps_Issues: Issues`) and warn against querying system catalogs.
  - **Review follow-ups.** The approval-creating actions resolve the `Approval` type through `AIEngine.Instance.ResolveAgentRequestTypeID` (the request-type cache shipped with the CRUD key-shape fix) instead of a hardcoded id (new result code `REQUEST_TYPE_NOT_FOUND`); the cockpit resolves the agent by name too. The inter-agent and outbound-call actions are renamed after what they do: `Send Inter-Agent Request` (`SendInterAgentRequestAction`, envelope type `InterAgentCoordinationEnvelope`, delivery mode `InterAgent`; the previous `InterAgentCoS` value is still accepted on in-flight rows) and `Prepare Outbound Call Brief` (`PrepareOutboundCallBriefAction`, `OutboundCallBrief`). `AgentWakeTriggerService` resolves inbound-mailbox senders through `UserCache` (roles loaded) and serializes wake upserts per user, agent and workstream. `CredentialEngine` hides `UserOAuth3LO:*` rows from the shared accessors (`Credentials`, `GetCredentialById`, `GetCredentialByName`, `GetDefaultCredentialForType`), checks the stored owner before overwriting a delegated row, and serializes the delegated create path.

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

### Patch Changes

- 709de1a: Anonymous realtime sessions are now isolated per visitor (#4931). Before, every anonymous visitor (a web-widget guest or an anonymous magic-link invitee) authenticated as the one shared Anonymous user, and the realtime session write gates compared only that user id, so a visitor who learned another visitor's session id could relay into it, close it, heartbeat it, drive its remote browser, or restore its state into a new session.
  - `UserInfo.AnonymousVisitorID` (`@memberjunction/core`) carries the token's `mj_sid`. An anonymous token without `mj_sid` is refused at sign-in.
  - One scope identity per session (`ResolveSessionScopeIdentity`, `@memberjunction/server`): the token's resource scope (`MagicLinkScope.ResourceID`) when it carries one, else the anonymous visitor's `mj_sid`. `SessionManager` stamps it as the session conversation's `ExternalID`, and `AuthorizeSessionAccess` compares it. A widget guest's resource scope is its `mj_sid`; redemptions of one resource-scoped anonymous invite share that scope by design and keep matching the `{{ScopeResourceID}}` row filters; redemptions of an unscoped multi-use invite are told apart by `mj_sid`.
  - All five write gates (`LoadOwnedRealtimeSession`, `AgentSessionResolver`, `RemoteBrowserActionResolver`, and the `lastSessionId` restore paths in `RealtimeClientSessionResolver`) go through `AuthorizeSessionAccess`.
  - `MJ: Conversations` and `MJ: AI Agent Sessions` (`@memberjunction/core-entities-server`) refuse an anonymous visitor changing `ExternalID` / `ConversationID` on an existing row, so the ownership key cannot be rewritten through generic CRUD under a role whose row filter is by user id. That includes a transaction group's `'Use'` variable on the key or on `ID`, which sets its field after validation; the protected-`Config` check on `MJ: AI Agent Sessions` also refuses a `'Use'` variable on `Config` or `ID`.
  - A named user with a resource-scoped link may also use its own session on a conversation that carries no scope stamp (one started from the Conversations app) when it can read that conversation; a conversation stamped with another scope, or one it cannot read, is still refused. `LoadSessionConversationScope` reports whether the read succeeded.
  - `SessionManager.CreateSession` refuses an anonymous caller that supplies a conversation it cannot read or whose `ExternalID` is not its own scope identity.
  - `POST /widget/session/refresh` now requires the current guest token as `Authorization: Bearer <token>` (accepted up to 300 s after it expires) plus a `DPoP` proof signed by the key the widget registered at mint (`proofKey` in the mint body; its RFC 7638 thumbprint is the token's `cnf.jkt`). It keeps the token's `mj_sid`, so a refreshed guest keeps its session, its row filters and its session-events subscription. A guest session ends 12 h after its first mint (`mj_sid_iat`, `MAX_GUEST_SESSION_SECONDS`); no token outlives that, and refresh is refused once less than 120 s remain (`MIN_REFRESHED_TOKEN_SECONDS`), so the widget's last refresh restarts the session instead of looping into the rate limiter. The proof protocol (`CreateProofOfPossessionKey`, `CreateProofOfPossessionJwt`, `VerifyProofOfPossessionJwt`, `ComputeJwkThumbprint`) is in `@memberjunction/global`. `WidgetKeyClient` (`@memberjunction/ng-realtime-widget`) and `WidgetSessionClient` (`@memberjunction/realtime-widget`) register the key and sign each refresh. When the server refuses a refresh (401/403), the web widget mints a new session and tells the visitor; `WidgetSessionError` carries the status. Both clients sign the refresh proof on the server's clock, learned from each issued token's `iat` (the HTTP `Date` header is not readable cross-origin), and the web widget times its refresh on it too, so a visitor whose device clock is minutes off keeps one session instead of restarting it at each refresh. The key needs Web Crypto, which browsers expose only in a secure context, so both widgets now need a host page served over HTTPS (or `localhost`); on a plain `http://` page the web widget shows nothing and logs `[mj-widget] The support widget needs a secure context …` to the console (`StartEmbeddedWidget`, which the embed bundle runs, never rejects).
  - A web-widget guest's text chat shows the agent's reply again. The agent runs as the system user, but since MJ#4791 only a conversation's owner (or a grantee) may write its messages, so every reply save was refused and the widget waited forever. `AgentRunner.RunAgentInConversation` takes a `ConversationWriter` (`@memberjunction/ai-agents`); `ElevateUserPayload` records the guest as `UserPayload.ElevatedFrom`, and `RunAIAgentResolver` passes it, so the reply is written as the guest and the run's own records as the system user. The run's status events (progress, streaming, completion, the liveness pulse) are stamped with the same guest (`StatusUpdateOwnerID`), so the guest's socket receives them; before, they carried the system user's id and the `statusUpdates` filter dropped every one. For an anonymous visitor the owner key is its user id plus its scope identity (`StatusUpdateOwnerKey`), and the filter rebuilds the same key from the connection, so a visitor who sends another visitor's (client-chosen) `x-session-id` does not receive that visitor's events.
  - `@memberjunction/realtime-widget`'s `build` now also runs `bundle`, so `dist/embed/mj-widget.js` is rebuilt with the package instead of only when someone remembers the separate step.
  - When the agent's reply cannot be saved, `RunAgentInConversation` now throws with the reason instead of only logging it. It still runs the artifact and media steps first, so the run's artifacts and `AIAgentRunMedia` are kept; for a caller-supplied `conversationDetailId` (which can never take the reply) it links nothing to that row and keeps only the `AIAgentRunMedia` rows. `RunAIAgentResolver` publishes a failed completion with the reason whenever a run throws, so a fire-and-forget client (the web widget, Explorer) learns of the failure at once instead of waiting out its idle timeout and then reconciling the run as a success.

  **Deploy together:** a widget bundle older than this release cannot refresh and gets 403 at its first refresh; a self-hosted copy of `mj-widget.js` must be replaced with the one this release builds. Guest tokens issued before the deploy carry no `cnf`, so they cannot be refreshed; the updated web widget then starts a new session. An anonymous magic-link session without a resource scope that was started before the deploy is refused after it; the visitor starts a new session.

- 663ff80: Regenerate the class-registration manifests so they include the per-connection integration catalog entities (`MJCompanyIntegrationObjectEntity`, `MJCompanyIntegrationObjectFieldEntity`) and the local dev auth providers (`MJLocalDevProvider`, `LocalDevProvider`). Without them those classes can be tree-shaken out of bootstrapped apps, and `next`'s manifest freshness check fails.
- 49d0d3c: Server-set query parameters, `Context` in query templates, and fingerprint-bound approvals (#4789 A17). All opt-in: a query with no server-set parameter and no `Context`, run without `RequireApproved`, renders and runs exactly as before.
  - **Server-set parameters.** `QueryParameterInfo.IsServerSet` mirrors the new column. `RunQueryParams.ServerParameters` carries values only server code sets; a caller value (`Parameters`) for a server-set parameter, for a name that reaches a composed query's server-set parameter, or for `Context` is refused with an error naming it, and logged. A required server-set parameter with no server value refuses the run. Server values are left out of `AppliedParameters`, bound in materialized reads, and never read from a GraphQL request. `SERVER_ONLY_RUN_QUERY_PARAMS` / `StripServerOnlyRunQueryParams` name `TimeZone` and `ServerParameters`.
  - **`Context` in templates.** `{{ Context.UserID }}`, `UserEmail`, `UserName`, `Now`, `Today`, `StartOfWeek/Month/Quarter/Year`, worked out on the server from the context user, the clock and the run's `TimeZone` (UTC when unset), and only when the template reads them. Query extraction keeps no parameter row for `Context`.
  - **Approvals.** Queries (`Status`), user views, dashboards and components (`ApprovalStatus`): a save that moves the status to Approved records the context user, the time and a fingerprint of the definition as stored (`ComputeQueryFingerprintAsync` and siblings in `@memberjunction/core-entities`); client values for those columns are ignored. `Get*ApprovalStateAsync` reports `Current`, `Stale` or `NotApproved`. New `MJDashboardEntityServer`. `RunQueryParams.RequireApproved` refuses a run unless the query, and each query it composes, has a current approval.
  - **Caches.** The RunQuery result-cache fingerprint (the `CacheLocal` layer and the external-source cache) now covers `ServerParameters` and the `Context` values a query reads; a result that reads `Context.Now`, and a `RequireApproved` run, are never cached.
  - Integration bundle `query-approvals` (IT120).

- Updated dependencies [622f166]
- Updated dependencies [68bb7e4]
- Updated dependencies [4c6a28b]
- Updated dependencies [cc36de5]
- Updated dependencies [c4645bc]
- Updated dependencies [709de1a]
- Updated dependencies [35012c0]
- Updated dependencies [18e3602]
- Updated dependencies [17341cd]
- Updated dependencies [d43d86e]
- Updated dependencies [f7a43b2]
- Updated dependencies [cc41d33]
- Updated dependencies [281724a]
- Updated dependencies [6770aad]
- Updated dependencies [c0ebd70]
- Updated dependencies [ea1a2fb]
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
- Updated dependencies [b5c11d3]
- Updated dependencies [c4645bc]
- Updated dependencies [a1a7e2c]
- Updated dependencies [c4645bc]
- Updated dependencies [a65dfb8]
- Updated dependencies [cb205de]
- Updated dependencies [914e6ff]
- Updated dependencies [f26084f]
- Updated dependencies [96c44bf]
- Updated dependencies [1141164]
- Updated dependencies [0c8adca]
- Updated dependencies [dae1d31]
- Updated dependencies [10ba687]
- Updated dependencies [cc9fa3c]
- Updated dependencies [315e8f7]
- Updated dependencies [4c97994]
- Updated dependencies [a8bda68]
- Updated dependencies [74a3420]
- Updated dependencies [f75f559]
- Updated dependencies [ff73341]
- Updated dependencies [8ec184d]
- Updated dependencies [db4e210]
- Updated dependencies [d296edd]
- Updated dependencies [6a5fb64]
- Updated dependencies [fd84ab1]
- Updated dependencies [0e93e1f]
- Updated dependencies [68f5c01]
- Updated dependencies [48c974e]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [5b41d48]
- Updated dependencies [718b01c]
- Updated dependencies [374b1a4]
- Updated dependencies [ced8414]
- Updated dependencies [5ba9ce9]
  - @memberjunction/ai-core-plus@6.2.0-edge.6
  - @memberjunction/ai-agents@6.2.0-edge.6
  - @memberjunction/actions-base@6.2.0-edge.6
  - @memberjunction/core-actions@6.2.0-edge.6
  - @memberjunction/core-entities@6.2.0-edge.6
  - @memberjunction/core@6.2.0-edge.6
  - @memberjunction/core-entities-server@6.2.0-edge.6
  - @memberjunction/generic-database-provider@6.2.0-edge.6
  - @memberjunction/server@6.2.0-edge.6
  - @memberjunction/codegen-lib@6.2.0-edge.6
  - @memberjunction/testing-integration@6.2.0-edge.6
  - @memberjunction/ai-anthropic@6.2.0-edge.6
  - @memberjunction/communication-types@6.2.0-edge.6
  - @memberjunction/communication-ms-graph@6.2.0-edge.6
  - @memberjunction/ai-bridge-server@6.2.0-edge.6
  - @memberjunction/ai-engine-base@6.2.0-edge.6
  - @memberjunction/auth-providers@6.2.0-edge.6
  - @memberjunction/content-pipeline@6.2.0-edge.6
  - @memberjunction/record-set-processor@6.2.0-edge.6
  - @memberjunction/content-autotagging@6.2.0-edge.6
  - @memberjunction/actions-content-autotag@6.2.0-edge.6
  - @memberjunction/ai-vectors-pinecone@6.2.0-edge.6
  - @memberjunction/ai-vectors-qdrant@6.2.0-edge.6
  - @memberjunction/ai-vectors-pgvector@6.2.0-edge.6
  - @memberjunction/ai-prompts@6.2.0-edge.6
  - @memberjunction/integration-engine@6.2.0-edge.6
  - @memberjunction/ai-vector-dupe@6.2.0-edge.6
  - @memberjunction/ai-vectors-memory@6.2.0-edge.6
  - @memberjunction/storage@6.2.0-edge.6
  - @memberjunction/ai-elevenlabs@6.2.0-edge.6
  - @memberjunction/action-runtime-host@6.2.0-edge.6
  - @memberjunction/actions@6.2.0-edge.6
  - @memberjunction/ai-agent-harness@6.2.0-edge.6
  - @memberjunction/data-context-server@6.2.0-edge.6
  - @memberjunction/entity-communications-base@6.2.0-edge.6
  - @memberjunction/feature-pipelines-engine@6.2.0-edge.6
  - @memberjunction/record-cloning@6.2.0-edge.6
  - @memberjunction/scheduling-engine@6.2.0-edge.6
  - @memberjunction/search-engine@6.2.0-edge.6
  - @memberjunction/templates@6.2.0-edge.6
  - @memberjunction/ai-gemini@6.2.0-edge.6
  - @memberjunction/ai-openai@6.2.0-edge.6
  - @memberjunction/ai-groq@6.2.0-edge.6
  - @memberjunction/ai-cerebras@6.2.0-edge.6
  - @memberjunction/ai-reranker@6.2.0-edge.6
  - @memberjunction/dynamic-packages@6.2.0-edge.6
  - @memberjunction/ai-openrouter@6.2.0-edge.6
  - @memberjunction/predictive-studio@6.2.0-edge.6
  - @memberjunction/task-graph@6.2.0-edge.6
  - @memberjunction/ai-agent-manager@6.2.0-edge.6
  - @memberjunction/database-designer-core@6.2.0-edge.6
  - @memberjunction/ai-form-builder@6.2.0-edge.6
  - @memberjunction/computer-use-engine@6.2.0-edge.6
  - @memberjunction/ai-segmentation@6.2.0-edge.6
  - @memberjunction/messaging-adapters@6.2.0-edge.6
  - @memberjunction/rubrics@6.2.0-edge.6
  - @memberjunction/testing-engine@6.2.0-edge.6
  - @memberjunction/database-designer-actions@6.2.0-edge.6
  - @memberjunction/actions-apollo@6.2.0-edge.6
  - @memberjunction/actions-bizapps-accounting@6.2.0-edge.6
  - @memberjunction/actions-bizapps-crm@6.2.0-edge.6
  - @memberjunction/actions-bizapps-formbuilders@6.2.0-edge.6
  - @memberjunction/actions-bizapps-lms@6.2.0-edge.6
  - @memberjunction/actions-bizapps-social@6.2.0-edge.6
  - @memberjunction/actions-peopledatalabs@6.2.0-edge.6
  - @memberjunction/archiving-action@6.2.0-edge.6
  - @memberjunction/encryption@6.2.0-edge.6
  - @memberjunction/integration-actions@6.2.0-edge.6
  - @memberjunction/scheduling-actions@6.2.0-edge.6
  - @memberjunction/ai-assemblyai@6.2.0-edge.6
  - @memberjunction/ai-azure@6.2.0-edge.6
  - @memberjunction/ai-bedrock@6.2.0-edge.6
  - @memberjunction/ai-betty@6.2.0-edge.6
  - @memberjunction/ai-betty-bot@6.2.0-edge.6
  - @memberjunction/ai-blackforestlabs@6.2.0-edge.6
  - @memberjunction/ai-cloudflare@6.2.0-edge.6
  - @memberjunction/ai-cohere@6.2.0-edge.6
  - @memberjunction/ai-deepinfra@6.2.0-edge.6
  - @memberjunction/ai-fireworks@6.2.0-edge.6
  - @memberjunction/ai-heygen@6.2.0-edge.6
  - @memberjunction/ai-huggingface@6.2.0-edge.6
  - @memberjunction/ai-inception@6.2.0-edge.6
  - @memberjunction/ai-inworld@6.2.0-edge.6
  - @memberjunction/ai-lmstudio@6.2.0-edge.6
  - @memberjunction/ai-llamacpp@6.2.0-edge.6
  - @memberjunction/ai-local-embeddings@6.2.0-edge.6
  - @memberjunction/ai-minimax@6.2.0-edge.6
  - @memberjunction/ai-mistral@6.2.0-edge.6
  - @memberjunction/ai-ollama@6.2.0-edge.6
  - @memberjunction/ai-recommendations-rex@6.2.0-edge.6
  - @memberjunction/ai-siliconflow@6.2.0-edge.6
  - @memberjunction/ai-systemone@6.2.0-edge.6
  - @memberjunction/ai-vertex@6.2.0-edge.6
  - @memberjunction/ai-zhipu@6.2.0-edge.6
  - @memberjunction/ai-xai@6.2.0-edge.6
  - @memberjunction/ai-bridge-livekit@6.2.0-edge.6
  - @memberjunction/remote-browser-server@6.2.0-edge.6
  - @memberjunction/queue@6.2.0-edge.6
  - @memberjunction/feature-pipelines@6.2.0-edge.6
  - @memberjunction/tag-engine-base@6.2.0-edge.6
  - @memberjunction/ai-bridge-ringcentral@6.2.0-edge.6
  - @memberjunction/ai-bridge-teams@6.2.0-edge.6
  - @memberjunction/ai-bridge-twilio@6.2.0-edge.6
  - @memberjunction/ai-bridge-vonage@6.2.0-edge.6
  - @memberjunction/archiving-engine@6.2.0-edge.6
  - @memberjunction/communication-sendgrid@6.2.0-edge.6
  - @memberjunction/doc-utils@6.2.0-edge.6
  - @memberjunction/external-data-sources@6.2.0-edge.6
  - @memberjunction/external-data-source-databricks@6.2.0-edge.6
  - @memberjunction/external-data-source-mongodb@6.2.0-edge.6
  - @memberjunction/external-data-source-mysql@6.2.0-edge.6
  - @memberjunction/external-data-source-oracle@6.2.0-edge.6
  - @memberjunction/external-data-source-postgres@6.2.0-edge.6
  - @memberjunction/external-data-source-sqlserver@6.2.0-edge.6
  - @memberjunction/external-data-source-snowflake@6.2.0-edge.6
  - @memberjunction/react-linter@6.2.0-edge.6
  - @memberjunction/record-comparison@6.2.0-edge.6
  - @memberjunction/scheduling-engine-base@6.2.0-edge.6
  - @memberjunction/web-search-engine@6.2.0-edge.6
  - @memberjunction/work-queue-engine@6.2.0-edge.6
  - @memberjunction/esignature@6.2.0-edge.6
  - @memberjunction/geo-core@6.2.0-edge.6
  - @memberjunction/remote-browser-selfhost@6.2.0-edge.6
  - @memberjunction/ai-vectors-memory-server@6.2.0-edge.6
  - @memberjunction/ai-vectors-sqlserver@6.2.0-edge.6
  - @memberjunction/record-cloning-base@6.2.0-edge.6
  - @memberjunction/rubrics-base@6.2.0-edge.6
  - @memberjunction/server-extensions-core@6.2.0-edge.6
  - @memberjunction/work-queue-samples@6.2.0-edge.6
  - @memberjunction/work-queue-server@6.2.0-edge.6
  - @memberjunction/esignature-docusign@6.2.0-edge.6
  - @memberjunction/esignature-dropboxsign@6.2.0-edge.6
  - @memberjunction/esignature-pandadoc@6.2.0-edge.6
  - @memberjunction/ai-provider-bundle@6.2.0-edge.6

## 6.2.0-edge.5

### Minor Changes

- b14c72f: Add the personal Chief of Staff (`Chief of Staff`) AI agent, per-user narrowed governance (`MJ: AI Agent User Policies` + `AgentUserPolicyEngine`), 3-Tier Wake Gate on `MJ: User Routines` (`RoutineType = 'AgentWake'`), user-scoped calendar/email/availability actions (`EnterpriseMailboxSecurityGate`), and Communication Dashboard enterprise governance cards.
- 1cb1d52: Login Studio: design the Explorer sign-in page on the default theme.
  - **Schema:** `MJ: Themes` gains `LoginScreen` (published) and `LoginScreenDraft`. `MJThemeEntityExtended`
    refuses a design the login screen cannot draw safely (`StoredLoginDesignProblems` in
    `@memberjunction/theme-engine`, the same contract the editor checks).
  - **App:** Login Studio (`LoginStudioResource`) edits blocks, layout, background and colors, saves a draft
    and publishes it.
  - **Public route:** `GET /auth/login-screen` serves the default Active theme's published design, logos and
    seeds, sanitized (`SanitizePublicLoginScreen`) on the server and again in the browser. Drafts are never
    served to anonymous visitors; signed-in users who can read themes can read them.
  - **Login screen:** `<mj-explorer-app>` draws a published design through `<mj-login-region>` and wears the
    default theme's brand colors before sign-in. A host's `mjLoginSlot` templates still win;
    `UsePublishedLoginScreen = false` keeps the screen as the host's own inputs and CSS draw it.

- 230cdad: Add two decision models, each with a driver for its vendor's own API. Both are unmeasured in MJ, and their probabilities are not calibrated.
  - **SubQ Snap** (new vendor Subquadratic, PowerRank 43): `SubQDecision` in `@memberjunction/ai-systemone` speaks SubQ's System One API (`subq-snap-preview`, public preview). A 402 is `NoCredit`, and a 403 or 422 a `ModelError`.
  - **Mercury Decide** (Inception Labs, PowerRank 44): `InceptionDecision` in `@memberjunction/ai-inception` speaks Inception's System One API (`mercury-decide`). A 402 is `NoCredit` and a 422 a `ModelError`. Also served through OpenRouter (`OpenRouterDecision`).

  Shared in `@memberjunction/ai`:
  - `BaseHostedSystemOneDecision`, the base of the fixed-endpoint System One drivers: endpoint precedence (constructor, credential, default), the vendor's error message, and the missing-key check.
  - `ReadSystemOneErrorMessage` (the vendor's message from an error body), `RedactSecret`, and the protected `GetHTTPErrorType` hook (a status's error type, attached as a failover-eligible classification).

  Changes to existing drivers:
  - `SystemOneDecision` and `PerplexityDecision` error messages also read SubQ-style `detail` objects, and an empty `detail` falls through to `error`.
  - Every `BaseSystemOneDecision` driver redacts the API key (for `CloudflareDecision`, also its token alone) from HTTP error messages, before any truncation and again after the vendor message is decoded; a key under 8 characters is left as is.
  - `PerplexityDecision` now extends `BaseHostedSystemOneDecision`, with no change in behaviour.

  **Default Decision.** Its bindings are unchanged, but every active Decision model joins its power-matched fallbacks, ordered by PowerRank distance from its target (57). Mercury Decide and SubQ Snap are the last. A fallback is tried only when one of its rows has a credential: an OpenRouter key (as for Jev), a credential bound to the Inception Labs or Subquadratic vendor, or a default `API Key` credential is enough. To keep a model out, set its row's `Status` to `Inactive`.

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

- e38710c: Regenerate the server class-registration manifests to include `MJDataContextItemEntityServer`, which #5266 added without regenerating them. Until this lands, `next`'s Build job fails "Committed class-registration manifests are STALE".
- Updated dependencies [3b0e8db]
- Updated dependencies [0d81c53]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [fd780a9]
- Updated dependencies [39b35f1]
- Updated dependencies [0cc6b08]
- Updated dependencies [3080e83]
- Updated dependencies [52b9fd5]
- Updated dependencies [c159e2f]
- Updated dependencies [29129bd]
- Updated dependencies [db39145]
- Updated dependencies [8729a08]
- Updated dependencies [b14c72f]
- Updated dependencies [5e4205c]
- Updated dependencies [f75b7b4]
- Updated dependencies [8443fd2]
- Updated dependencies [2ed72d8]
- Updated dependencies [832c63c]
- Updated dependencies [d26183d]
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
- Updated dependencies [55184f1]
- Updated dependencies [e5675dc]
- Updated dependencies [c6d1232]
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
- Updated dependencies [a750fa5]
- Updated dependencies [5f707d1]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [3cb20c0]
- Updated dependencies [d1b1958]
- Updated dependencies [e1f2583]
- Updated dependencies [8389c99]
- Updated dependencies [03c085c]
- Updated dependencies [dc38250]
- Updated dependencies [04fec10]
  - @memberjunction/generic-database-provider@6.2.0-edge.5
  - @memberjunction/core-entities@6.2.0-edge.5
  - @memberjunction/ai-agents@6.2.0-edge.5
  - @memberjunction/ai-prompts@6.2.0-edge.5
  - @memberjunction/server@6.2.0-edge.5
  - @memberjunction/testing-integration@6.2.0-edge.5
  - @memberjunction/ai-core-plus@6.2.0-edge.5
  - @memberjunction/actions-base@6.2.0-edge.5
  - @memberjunction/actions@6.2.0-edge.5
  - @memberjunction/core-actions@6.2.0-edge.5
  - @memberjunction/ai-engine-base@6.2.0-edge.5
  - @memberjunction/task-graph@6.2.0-edge.5
  - @memberjunction/core@6.2.0-edge.5
  - @memberjunction/server-extensions-core@6.2.0-edge.5
  - @memberjunction/archiving-engine@6.2.0-edge.5
  - @memberjunction/archiving-action@6.2.0-edge.5
  - @memberjunction/communication-types@6.2.0-edge.5
  - @memberjunction/communication-ms-graph@6.2.0-edge.5
  - @memberjunction/core-entities-server@6.2.0-edge.5
  - @memberjunction/scheduling-engine@6.2.0-edge.5
  - @memberjunction/codegen-lib@6.2.0-edge.5
  - @memberjunction/ai-agent-harness@6.2.0-edge.5
  - @memberjunction/action-runtime-host@6.2.0-edge.5
  - @memberjunction/record-set-processor@6.2.0-edge.5
  - @memberjunction/storage@6.2.0-edge.5
  - @memberjunction/search-engine@6.2.0-edge.5
  - @memberjunction/ai-recommendations-rex@6.2.0-edge.5
  - @memberjunction/content-autotagging@6.2.0-edge.5
  - @memberjunction/ai-gemini@6.2.0-edge.5
  - @memberjunction/ai-vertex@6.2.0-edge.5
  - @memberjunction/messaging-adapters@6.2.0-edge.5
  - @memberjunction/ai-ollama@6.2.0-edge.5
  - @memberjunction/ai-systemone@6.2.0-edge.5
  - @memberjunction/ai-inception@6.2.0-edge.5
  - @memberjunction/ai-cloudflare@6.2.0-edge.5
  - @memberjunction/ai-reranker@6.2.0-edge.5
  - @memberjunction/ai-anthropic@6.2.0-edge.5
  - @memberjunction/ai-azure@6.2.0-edge.5
  - @memberjunction/ai-bedrock@6.2.0-edge.5
  - @memberjunction/ai-betty@6.2.0-edge.5
  - @memberjunction/ai-betty-bot@6.2.0-edge.5
  - @memberjunction/ai-blackforestlabs@6.2.0-edge.5
  - @memberjunction/ai-cerebras@6.2.0-edge.5
  - @memberjunction/ai-cohere@6.2.0-edge.5
  - @memberjunction/ai-elevenlabs@6.2.0-edge.5
  - @memberjunction/ai-fireworks@6.2.0-edge.5
  - @memberjunction/ai-groq@6.2.0-edge.5
  - @memberjunction/ai-heygen@6.2.0-edge.5
  - @memberjunction/ai-lmstudio@6.2.0-edge.5
  - @memberjunction/ai-local-embeddings@6.2.0-edge.5
  - @memberjunction/ai-mistral@6.2.0-edge.5
  - @memberjunction/ai-openai@6.2.0-edge.5
  - @memberjunction/templates@6.2.0-edge.5
  - @memberjunction/feature-pipelines@6.2.0-edge.5
  - @memberjunction/feature-pipelines-engine@6.2.0-edge.5
  - @memberjunction/predictive-studio@6.2.0-edge.5
  - @memberjunction/record-cloning@6.2.0-edge.5
  - @memberjunction/react-linter@6.2.0-edge.5
  - @memberjunction/integration-engine@6.2.0-edge.5
  - @memberjunction/data-context-server@6.2.0-edge.5
  - @memberjunction/ai-vectors-memory@6.2.0-edge.5
  - @memberjunction/ai-xai@6.2.0-edge.5
  - @memberjunction/work-queue-engine@6.2.0-edge.5
  - @memberjunction/work-queue-server@6.2.0-edge.5
  - @memberjunction/ai-agent-manager@6.2.0-edge.5
  - @memberjunction/database-designer-actions@6.2.0-edge.5
  - @memberjunction/database-designer-core@6.2.0-edge.5
  - @memberjunction/ai-form-builder@6.2.0-edge.5
  - @memberjunction/tag-engine-base@6.2.0-edge.5
  - @memberjunction/computer-use-engine@6.2.0-edge.5
  - @memberjunction/ai-bridge-livekit@6.2.0-edge.5
  - @memberjunction/ai-bridge-ringcentral@6.2.0-edge.5
  - @memberjunction/ai-bridge-teams@6.2.0-edge.5
  - @memberjunction/ai-bridge-twilio@6.2.0-edge.5
  - @memberjunction/ai-bridge-vonage@6.2.0-edge.5
  - @memberjunction/ai-bridge-server@6.2.0-edge.5
  - @memberjunction/remote-browser-server@6.2.0-edge.5
  - @memberjunction/ai-segmentation@6.2.0-edge.5
  - @memberjunction/ai-vector-dupe@6.2.0-edge.5
  - @memberjunction/actions-apollo@6.2.0-edge.5
  - @memberjunction/actions-bizapps-accounting@6.2.0-edge.5
  - @memberjunction/actions-bizapps-crm@6.2.0-edge.5
  - @memberjunction/actions-bizapps-formbuilders@6.2.0-edge.5
  - @memberjunction/actions-bizapps-lms@6.2.0-edge.5
  - @memberjunction/actions-bizapps-social@6.2.0-edge.5
  - @memberjunction/actions-content-autotag@6.2.0-edge.5
  - @memberjunction/actions-peopledatalabs@6.2.0-edge.5
  - @memberjunction/entity-communications-base@6.2.0-edge.5
  - @memberjunction/communication-sendgrid@6.2.0-edge.5
  - @memberjunction/doc-utils@6.2.0-edge.5
  - @memberjunction/encryption@6.2.0-edge.5
  - @memberjunction/external-data-sources@6.2.0-edge.5
  - @memberjunction/external-data-source-databricks@6.2.0-edge.5
  - @memberjunction/external-data-source-mongodb@6.2.0-edge.5
  - @memberjunction/external-data-source-mysql@6.2.0-edge.5
  - @memberjunction/external-data-source-oracle@6.2.0-edge.5
  - @memberjunction/external-data-source-postgres@6.2.0-edge.5
  - @memberjunction/external-data-source-sqlserver@6.2.0-edge.5
  - @memberjunction/external-data-source-snowflake@6.2.0-edge.5
  - @memberjunction/integration-actions@6.2.0-edge.5
  - @memberjunction/queue@6.2.0-edge.5
  - @memberjunction/record-comparison@6.2.0-edge.5
  - @memberjunction/rubrics@6.2.0-edge.5
  - @memberjunction/scheduling-actions@6.2.0-edge.5
  - @memberjunction/scheduling-engine-base@6.2.0-edge.5
  - @memberjunction/testing-engine@6.2.0-edge.5
  - @memberjunction/web-search-engine@6.2.0-edge.5
  - @memberjunction/esignature@6.2.0-edge.5
  - @memberjunction/geo-core@6.2.0-edge.5
  - @memberjunction/ai-assemblyai@6.2.0-edge.5
  - @memberjunction/ai-deepinfra@6.2.0-edge.5
  - @memberjunction/ai-huggingface@6.2.0-edge.5
  - @memberjunction/ai-inworld@6.2.0-edge.5
  - @memberjunction/ai-llamacpp@6.2.0-edge.5
  - @memberjunction/ai-minimax@6.2.0-edge.5
  - @memberjunction/ai-openrouter@6.2.0-edge.5
  - @memberjunction/ai-siliconflow@6.2.0-edge.5
  - @memberjunction/ai-zhipu@6.2.0-edge.5
  - @memberjunction/ai-vectors-pinecone@6.2.0-edge.5
  - @memberjunction/remote-browser-selfhost@6.2.0-edge.5
  - @memberjunction/ai-vectors-memory-server@6.2.0-edge.5
  - @memberjunction/ai-vectors-qdrant@6.2.0-edge.5
  - @memberjunction/ai-vectors-sqlserver@6.2.0-edge.5
  - @memberjunction/ai-vectors-pgvector@6.2.0-edge.5
  - @memberjunction/auth-providers@6.2.0-edge.5
  - @memberjunction/record-cloning-base@6.2.0-edge.5
  - @memberjunction/rubrics-base@6.2.0-edge.5
  - @memberjunction/work-queue-samples@6.2.0-edge.5
  - @memberjunction/esignature-docusign@6.2.0-edge.5
  - @memberjunction/esignature-dropboxsign@6.2.0-edge.5
  - @memberjunction/esignature-pandadoc@6.2.0-edge.5
  - @memberjunction/ai-provider-bundle@6.2.0-edge.5
  - @memberjunction/dynamic-packages@6.2.0-edge.5

## 6.2.0-edge.4

### Minor Changes

- 10c2311: Add the Clef and Kev decision models and two drivers to reach them. `CloudflareDecision`, in the new `@memberjunction/ai-cloudflare` package, calls Cloudflare's Clef and Clef-flash on Workers AI (`@cf/cloudflare/clef`, `@cf/cloudflare/clef-flash`); its account ID comes from a `<accountId>:<apiToken>` key, a credential's `accountId`, or `CLOUDFLARE_ACCOUNT_ID`, and `CLOUDFLARE_WORKERS_AI_BASE_URL` or a credential's `endpoint` routes it through an AI Gateway. `SystemOneDecision`, in the new `@memberjunction/ai-systemone` package, calls any server with a `/v1/systemone` route (Kev's own server, llama.cpp's `llama-server`, TypeSafe), with the endpoint from an `API Key with Endpoint` credential or `SYSTEMONE_BASE_URL` and an optional bearer token. The System One wire mapping that Jev, Kev and Clef share moves out of `OpenRouterDecision` into a new `BaseSystemOneDecision` in `@memberjunction/ai`; `OpenRouterDecision` keeps its behaviour, statics and constructor, except that a key resolved from an AI Credential binding now sends the credential's `apiKey` as the bearer token instead of the credential's JSON, and a key that starts with `{` but is not valid JSON now fails before any request instead of being sent whole as the token. Metadata adds the `Cloudflare` and `System One Endpoint` vendors, the `Clef` and `Clef-flash` models, and `Kev-0.8B`, `Kev-4B`, `Kev-9B` and `Kev-27B` (Kev-4B also on OpenRouter, as `jaredpalmer/kev-4b-20260924`), with their limits and prices. The `Default Decision` prompt's bindings are unchanged. The one change in default behaviour: as active `Decision` models, the new models join the power-matched fallback candidates of any Decision prompt that does not require specific models, after its bound models, and only when their credentials resolve. `Default Decision` fails over across models (its `FailoverStrategy` is the column default, `SameModelDifferentVendor`, which `AIDecisionRunner` treats as the whole candidate list), so a call reaches one of them when every credentialed candidate ahead of it (Jev, when its key is set, and `LLM Decision`) has failed with an error that allows failover. Kev-4B on OpenRouter resolves with the OpenRouter key Jev already uses. A missing account ID, token or endpoint, or an API key that starts with `{` but is not valid JSON (a legacy `AI_VENDOR_API_KEY__*` value or runtime `apiKeys` entry; bound AI Credentials always arrive as valid JSON), fails a call before any request with a `NoCredentials` error that allows failover, so a misconfigured fallback does not stop the failover loop and a malformed key's text is never sent as a token.

  `BaseModelRunner` in `@memberjunction/ai-prompts` now finds a `ModelVendor` credential binding on any Active row of a model on a vendor, Inference Provider rows first, both when it checks whether a candidate has a credential and when it resolves one. It used to read only the first Active row, so for any model with both a Model Developer row and an Inference Provider row on one vendor (Clef and Clef-flash on Cloudflare, and many existing models, such as Claude 4.5 Opus on Anthropic, Grok 4 on x.ai, Gemini 3 Flash on Google and the OpenAI embedding models), a credential bound to the Inference Provider row was found only when that row happened to load first, which depends on the rows' keys. A binding on another model's row still does not apply. The fix applies to every runner built on `BaseModelRunner` (prompts and agents, embeddings, rerankers, image and media generation, and decisions), not only to decisions.

- 7384dd6: Conversation forks: a conversation is Main (the messages with no branch) plus forks (`MJ: Conversation Branches`). A fork starts at a message and shows as a chip under it (kind icon, up to three avatars, message count, name, last activity); it opens as a full view where the inherited history sits faded behind a dashed rail, up to a fork marker, and the fork's own messages behind a solid rail. "Fork from here" on one of your own messages opens a new fork that replaces that message at once (it starts from the message before it, the composer starts with the message's text, the fork is created on the first send and named from that message, and leaving without sending creates nothing), Edit ("Save as fork"; the original message stays) and Regenerate (the first answer stays) each start a fork. A Forks button lists every fork, nested under its parent, with All and Mine filters. Everyone who can see a conversation sees its forks and who started each one. What a person is looking at is per person and in memory; nothing about the view is stored on the conversation, and changing the view ends an active voice session.
  - New entity `MJ: Conversation Branches` with `Kind` (Fork, Edit, Regenerate; default Fork), `SourceDetailID` and `UserID`; new columns `ConversationDetail.BranchID` and `ConversationDetail.ReplacedAt` (migration, so `minor`).
  - New authorization `Conversations: Fork`, granted to the UI role. The server refuses to create a fork for a person without it; deny it to a role to turn forking off for that role's members. Each person can also switch forking off in My Profile ("Fork when I edit or regenerate"; user setting `mj.conversations.forking.v1`).
  - When forking is off for a person, Edit and Regenerate change the latest turn in place: Regenerate (latest answer) and "Save and resend" (latest user message) hide the current answer and run the agent again; earlier user messages can still be edited ("Save", shown as edited). A replaced answer keeps its row (`ReplacedAt` and `HiddenToUser` set) and is left out of the chat, export, pins, the mobile transcript, rubric subjects, the returning-visitor recap and every agent context read (`ConversationEngine.LiveRowsFilter` and `IsReplacedRow`). A turn a fork depends on is not changed in place.
  - Every writer sets `BranchID` itself (null is Main): the composer and its agent turns, `AgentRunner`, the task-graph deliverer, an agent request resumed from the Agent Requests dashboard or API (the fork of the message that started the run) and realtime transcripts (a voice session's fork is fixed when it starts). The server no longer stamps it and refuses a `BranchID` that names a fork of another conversation.
  - A fork that still has its own messages or child forks cannot be deleted on its own (its messages would move into Main); deleting the conversation deletes its forks and messages.
  - `ConversationEngine` gains `CreateFork`, `ForkPointFrom`, `EditForkPoint`, `RegenerateForkPoint`, `SourceRowsFilter`, `BuildForkSummaries`, `LoadForkSummaries`, `ForkDisplayName`, `LiveRowsFilter` and `IsReplacedRow`.
  - **Removed public Angular API** (the ParentID-based thread panel; a host app that binds any of these must drop the binding): `ConversationChatAreaComponent`'s `ThreadId` input and `ThreadOpened`/`ThreadClosed` outputs; the `ThreadPanelComponent` export; `ConversationWorkspaceComponent`'s `OpenThread`, `CloseThread` and `SelectedThreadId`; `ChatConversationsResource`'s `SelectedThreadId`, `OnThreadOpened` and `OnThreadClosed`; `MessageListComponent`'s `ReplyInThread` and `ViewThread` outputs. Their deprecated camelCase aliases (`threadId`, `threadOpened`, `threadClosed`, `openThread`, `closeThread`, `selectedThreadId`, `onThreadOpened`, `onThreadClosed`, `replyInThread`, `viewThread`) are removed with them.

  Message-anchored scope: every reader of one conversation reads one path through `ConversationScope` (`LoadScope`, `TrunkScope`, `ScopeFilter`, `ScopeSubquery`, `IsInScope`, `FilterToScope`, `ArtifactVersionScopeFilter`): the open view in the chat (window, pins, artifacts, agent polling, export, voice start), and Main for the mobile app, the realtime widget, meeting transcripts, the conversation overview, rubric subjects and the returning-visitor recap. Artifact history is path-aware: the viewer takes a `Scope` input and lists only the versions a message on the path links (any direction) or that no message links, labels a gap as `v4 · from v2`, and falls back to the newest visible version with a notice. Search results carry the fork of each hit; opening one opens that fork, or Main. Skip requests carry `conversationBranchID` from the reply's fork, so Skip Brain keeps one mirror record per path.

- c0ebd97: New package `@memberjunction/actions-peopledatalabs`: a table-agnostic People Data Labs client
  (bulk person enrichment with education and employment history, person search, a size-1 count, and
  the free school autocomplete and cleaner), a credentials resolver (a company's `People Data Labs`
  Company Integration credential, else `PDL_API_KEY`), and the `People Data Labs - Enrich People`
  action, which returns data and writes nothing. Adds the `People Data Labs` row to `MJ: Integrations`
  (new `metadata/integrations/`) and registers the package in both server bootstrap manifests.
- 7dc604e: Add Perplexity's `pplx-decider-v1-27b` as a Decision model. `PerplexityDecision`, in `@memberjunction/ai-systemone`, calls Perplexity's Decisions API (`POST https://api.perplexity.ai/v1/decisions`, the model's only managed host) with a Perplexity API key as the bearer token; the endpoint can be overridden by the constructor or a credential's `endpoint`, and a missing key fails before any request with a `NoCredentials` error that allows failover. Metadata adds the `Perplexity` vendor (credential type `API Key`) and the `Perplexity Decider v1 27B` model, with Perplexity's limits (128 questions, 255 options, 10 levels, 262,144 input tokens) and price ($0.04 per million input tokens, output free). The `Default Decision` prompt's bindings are unchanged; as an active Decision model the Decider joins its power-matched fallbacks, after Jev and `LLM Decision`, once its key resolves.

### Patch Changes

- 91be34f: Gemini Live on Gemini Enterprise (Vertex AI): a server driver and a browser driver. `GeminiEnterpriseRealtime` (`@memberjunction/ai-vertex`) reads `AI_VENDOR_API_KEY__GeminiEnterpriseRealtime` (or a run's key), a JSON string in the shapes `VertexLLM` takes: an inline service account, a key-file path (environment key only), or neither for Application Default Credentials. A client-direct session goes through MJAPI's realtime relay: the mint issues one relay session per call, whose policy writes the Live setup from the connect config and adds a `google-auth-library` bearer token (scope `cloud-platform`) on each upstream open, never at the mint. The browser gets the relay URL, with the ticket in its path, and a pact whose config holds only the response modalities and the avatar's name: no system prompt, no tools, no credential. The upstream is the Vertex AI `v1` Live socket on the location's host (`us` and `eu` on `aiplatform.<location>.rep.googleapis.com`); the mint warns when the location is not `us`, `eu` or `us-central1`. A bridged session uses `@google/genai` in Vertex mode, audio only. The constructor never throws; a key that cannot be read fails the session with a reason that quotes none of it. `GeminiEnterpriseRealtimeClient` (`'gemini-enterprise'`, `@memberjunction/ai-realtime-client`) runs the web SDK in Vertex mode against the relay URL with a placeholder API key that never leaves the page, always states its response modalities (VIDEO while it shows the avatar), and resumes on the same URL. Both Vertex drivers now read their key through shared helpers (`ParseVertexAICredentials`, `VertexKeySourceOf`, `CreateVertexAuthClient`, `VertexGenAIOptions`) and build the `google-auth-library` client themselves instead of passing the deprecated `keyFile` or `credentials` options to `GoogleAuth`: an inline service account becomes a `JWT` client with the `cloud-platform` scope, and a key without credentials still uses Application Default Credentials. **Change to run-key handling in `VertexLLM`: a key may name a key file (`keyFilePath`) only when it is the driver's environment key (`AI_VENDOR_API_KEY__VertexLLM`; `AI_VENDOR_API_KEY__GeminiEnterpriseRealtime` for the realtime driver), byte for byte. A run's key (`apiKeys`), an MJ Credential (the Google Cloud Platform credential type's Key File Path) or any other key that names a key file is refused when the client is created, with an error that does not quote the path; use an inline service account (`serviceAccountJson`) or Application Default Credentials instead.** Environment keys behave as before: MJ reads the key file and builds the client for its `type` (service account, authorized user, impersonated service account, external account, GDCH). The file is now read when the client is created rather than at the first request, and its errors no longer quote the path. `GeminiRealtime` gains the protected `SessionPactFor`. The realtime runtime keeps the new client from being tree-shaken, and the server and browser class-registration manifests register the two drivers. Integration checks RD13 (the avatar from the voiced agent's persona, through the session prep) and RD14 (every realtime vendor DriverClass resolves). Nothing selects the Enterprise driver until its vendor row ships.
- Updated dependencies [96d6ec2]
- Updated dependencies [a709bb6]
- Updated dependencies [d17de94]
- Updated dependencies [51c469d]
- Updated dependencies [432cb73]
- Updated dependencies [293c316]
- Updated dependencies [eba8ade]
- Updated dependencies [155aa45]
- Updated dependencies [4412e85]
- Updated dependencies [6cd23e1]
- Updated dependencies [51634e7]
- Updated dependencies [1d6e3e8]
- Updated dependencies [de2dc2f]
- Updated dependencies [822ed69]
- Updated dependencies [1da00cb]
- Updated dependencies [92ecdf9]
- Updated dependencies [1aa4e00]
- Updated dependencies [acf0f5b]
- Updated dependencies [b73b878]
- Updated dependencies [989f7fe]
- Updated dependencies [b699a37]
- Updated dependencies [bd0ee83]
- Updated dependencies [fd2a410]
- Updated dependencies [0dbd455]
- Updated dependencies [dde482c]
- Updated dependencies [49f26d9]
- Updated dependencies [961d529]
- Updated dependencies [10c2311]
- Updated dependencies [a1e9d87]
- Updated dependencies [1a091ac]
- Updated dependencies [7384dd6]
- Updated dependencies [88e6902]
- Updated dependencies [bb3028a]
- Updated dependencies [6dc3aa9]
- Updated dependencies [c87f87a]
- Updated dependencies [0a7c255]
- Updated dependencies [1a95eaf]
- Updated dependencies [0a7c255]
- Updated dependencies [32fedd8]
- Updated dependencies [fcf8e1c]
- Updated dependencies [d86bcbc]
- Updated dependencies [ef182be]
- Updated dependencies [af6f892]
- Updated dependencies [59d47d5]
- Updated dependencies [aaf74ca]
- Updated dependencies [432fe69]
- Updated dependencies [69e19c5]
- Updated dependencies [7316ac3]
- Updated dependencies [91be34f]
- Updated dependencies [f5e317c]
- Updated dependencies [6055792]
- Updated dependencies [8ef5e86]
- Updated dependencies [a1eaf42]
- Updated dependencies [596855c]
- Updated dependencies [fdf6669]
- Updated dependencies [111a5f3]
- Updated dependencies [4c682c1]
- Updated dependencies [7e86ce0]
- Updated dependencies [5123afa]
- Updated dependencies [5e09eaf]
- Updated dependencies [e533f99]
- Updated dependencies [0c68021]
- Updated dependencies [584fc44]
- Updated dependencies [ad3f44f]
- Updated dependencies [1c76559]
- Updated dependencies [465c950]
- Updated dependencies [c28e243]
- Updated dependencies [08a4cfc]
- Updated dependencies [69bf67c]
- Updated dependencies [95e5dd9]
- Updated dependencies [0a27507]
- Updated dependencies [ecc5658]
- Updated dependencies [8bac4d6]
- Updated dependencies [be3dae0]
- Updated dependencies [c0ebd97]
- Updated dependencies [7dc604e]
- Updated dependencies [08b3d7b]
- Updated dependencies [35d3c95]
- Updated dependencies [33bd959]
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
- Updated dependencies [36380f9]
- Updated dependencies [b3db2aa]
- Updated dependencies [6c8798b]
- Updated dependencies [f0c78c3]
- Updated dependencies [5e21f50]
- Updated dependencies [35ed7b5]
- Updated dependencies [d0df5a1]
- Updated dependencies [d853bf8]
- Updated dependencies [e293b68]
- Updated dependencies [02bb563]
- Updated dependencies [c26b355]
- Updated dependencies [a66f4b0]
- Updated dependencies [ed326fb]
- Updated dependencies [afe9eb4]
- Updated dependencies [90829e3]
- Updated dependencies [ff58383]
- Updated dependencies [31057d8]
- Updated dependencies [57096ab]
- Updated dependencies [1ef460d]
- Updated dependencies [aac148b]
- Updated dependencies [a7fd6e9]
- Updated dependencies [f2f6f4b]
- Updated dependencies [a28ce42]
- Updated dependencies [9ce70b3]
- Updated dependencies [bc0e36f]
- Updated dependencies [e1942c7]
- Updated dependencies [382b9aa]
- Updated dependencies [d2cb42e]
- Updated dependencies [cbddadb]
- Updated dependencies [bdea87a]
- Updated dependencies [d52f9ba]
- Updated dependencies [0e5a4cd]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [b653746]
- Updated dependencies [d7acea0]
- Updated dependencies [57fea6a]
- Updated dependencies [b8a9e5e]
- Updated dependencies [d2ccfef]
- Updated dependencies [8a9d203]
- Updated dependencies [6b487b8]
  - @memberjunction/ai-agents@6.2.0-edge.4
  - @memberjunction/ai-core-plus@6.2.0-edge.4
  - @memberjunction/server@6.2.0-edge.4
  - @memberjunction/core-entities@6.2.0-edge.4
  - @memberjunction/ai-engine-base@6.2.0-edge.4
  - @memberjunction/ai-gemini@6.2.0-edge.4
  - @memberjunction/actions-apollo@6.2.0-edge.4
  - @memberjunction/ai-vertex@6.2.0-edge.4
  - @memberjunction/core-entities-server@6.2.0-edge.4
  - @memberjunction/ai-bridge-livekit@6.2.0-edge.4
  - @memberjunction/ai-bridge-server@6.2.0-edge.4
  - @memberjunction/storage@6.2.0-edge.4
  - @memberjunction/ai-bridge-teams@6.2.0-edge.4
  - @memberjunction/generic-database-provider@6.2.0-edge.4
  - @memberjunction/core@6.2.0-edge.4
  - @memberjunction/ai-openrouter@6.2.0-edge.4
  - @memberjunction/ai-prompts@6.2.0-edge.4
  - @memberjunction/ai-cloudflare@6.2.0-edge.4
  - @memberjunction/ai-systemone@6.2.0-edge.4
  - @memberjunction/ai-provider-bundle@6.2.0-edge.4
  - @memberjunction/codegen-lib@6.2.0-edge.4
  - @memberjunction/rubrics@6.2.0-edge.4
  - @memberjunction/ai-vector-dupe@6.2.0-edge.4
  - @memberjunction/dynamic-packages@6.2.0-edge.4
  - @memberjunction/encryption@6.2.0-edge.4
  - @memberjunction/testing-integration@6.2.0-edge.4
  - @memberjunction/scheduling-engine@6.2.0-edge.4
  - @memberjunction/testing-engine@6.2.0-edge.4
  - @memberjunction/ai-openai@6.2.0-edge.4
  - @memberjunction/core-actions@6.2.0-edge.4
  - @memberjunction/actions-peopledatalabs@6.2.0-edge.4
  - @memberjunction/predictive-studio@6.2.0-edge.4
  - @memberjunction/record-set-processor@6.2.0-edge.4
  - @memberjunction/ai-assemblyai@6.2.0-edge.4
  - @memberjunction/ai-elevenlabs@6.2.0-edge.4
  - @memberjunction/ai-inworld@6.2.0-edge.4
  - @memberjunction/ai-huggingface@6.2.0-edge.4
  - @memberjunction/search-engine@6.2.0-edge.4
  - @memberjunction/actions@6.2.0-edge.4
  - @memberjunction/database-designer-actions@6.2.0-edge.4
  - @memberjunction/templates@6.2.0-edge.4
  - @memberjunction/record-cloning-base@6.2.0-edge.4
  - @memberjunction/record-cloning@6.2.0-edge.4
  - @memberjunction/scheduling-actions@6.2.0-edge.4
  - @memberjunction/integration-engine@6.2.0-edge.4
  - @memberjunction/ai-agent-harness@6.2.0-edge.4
  - @memberjunction/ai-agent-manager@6.2.0-edge.4
  - @memberjunction/database-designer-core@6.2.0-edge.4
  - @memberjunction/ai-form-builder@6.2.0-edge.4
  - @memberjunction/action-runtime-host@6.2.0-edge.4
  - @memberjunction/messaging-adapters@6.2.0-edge.4
  - @memberjunction/task-graph@6.2.0-edge.4
  - @memberjunction/computer-use-engine@6.2.0-edge.4
  - @memberjunction/ai-reranker@6.2.0-edge.4
  - @memberjunction/ai-segmentation@6.2.0-edge.4
  - @memberjunction/content-autotagging@6.2.0-edge.4
  - @memberjunction/feature-pipelines@6.2.0-edge.4
  - @memberjunction/tag-engine-base@6.2.0-edge.4
  - @memberjunction/ai-recommendations-rex@6.2.0-edge.4
  - @memberjunction/ai-bridge-ringcentral@6.2.0-edge.4
  - @memberjunction/ai-bridge-twilio@6.2.0-edge.4
  - @memberjunction/ai-bridge-vonage@6.2.0-edge.4
  - @memberjunction/remote-browser-server@6.2.0-edge.4
  - @memberjunction/actions-base@6.2.0-edge.4
  - @memberjunction/actions-bizapps-accounting@6.2.0-edge.4
  - @memberjunction/actions-bizapps-crm@6.2.0-edge.4
  - @memberjunction/actions-bizapps-formbuilders@6.2.0-edge.4
  - @memberjunction/actions-bizapps-lms@6.2.0-edge.4
  - @memberjunction/actions-bizapps-social@6.2.0-edge.4
  - @memberjunction/actions-content-autotag@6.2.0-edge.4
  - @memberjunction/archiving-engine@6.2.0-edge.4
  - @memberjunction/communication-types@6.2.0-edge.4
  - @memberjunction/entity-communications-base@6.2.0-edge.4
  - @memberjunction/communication-ms-graph@6.2.0-edge.4
  - @memberjunction/communication-sendgrid@6.2.0-edge.4
  - @memberjunction/doc-utils@6.2.0-edge.4
  - @memberjunction/external-data-sources@6.2.0-edge.4
  - @memberjunction/external-data-source-databricks@6.2.0-edge.4
  - @memberjunction/external-data-source-mongodb@6.2.0-edge.4
  - @memberjunction/external-data-source-mysql@6.2.0-edge.4
  - @memberjunction/external-data-source-oracle@6.2.0-edge.4
  - @memberjunction/external-data-source-postgres@6.2.0-edge.4
  - @memberjunction/external-data-source-sqlserver@6.2.0-edge.4
  - @memberjunction/external-data-source-snowflake@6.2.0-edge.4
  - @memberjunction/integration-actions@6.2.0-edge.4
  - @memberjunction/queue@6.2.0-edge.4
  - @memberjunction/react-linter@6.2.0-edge.4
  - @memberjunction/record-comparison@6.2.0-edge.4
  - @memberjunction/scheduling-engine-base@6.2.0-edge.4
  - @memberjunction/web-search-engine@6.2.0-edge.4
  - @memberjunction/work-queue-engine@6.2.0-edge.4
  - @memberjunction/esignature@6.2.0-edge.4
  - @memberjunction/geo-core@6.2.0-edge.4
  - @memberjunction/ai-vectors-pinecone@6.2.0-edge.4
  - @memberjunction/ai-anthropic@6.2.0-edge.4
  - @memberjunction/ai-azure@6.2.0-edge.4
  - @memberjunction/ai-bedrock@6.2.0-edge.4
  - @memberjunction/ai-betty@6.2.0-edge.4
  - @memberjunction/ai-betty-bot@6.2.0-edge.4
  - @memberjunction/ai-blackforestlabs@6.2.0-edge.4
  - @memberjunction/ai-cerebras@6.2.0-edge.4
  - @memberjunction/ai-cohere@6.2.0-edge.4
  - @memberjunction/ai-deepinfra@6.2.0-edge.4
  - @memberjunction/ai-fireworks@6.2.0-edge.4
  - @memberjunction/ai-groq@6.2.0-edge.4
  - @memberjunction/ai-heygen@6.2.0-edge.4
  - @memberjunction/ai-inception@6.2.0-edge.4
  - @memberjunction/ai-lmstudio@6.2.0-edge.4
  - @memberjunction/ai-llamacpp@6.2.0-edge.4
  - @memberjunction/ai-local-embeddings@6.2.0-edge.4
  - @memberjunction/ai-minimax@6.2.0-edge.4
  - @memberjunction/ai-mistral@6.2.0-edge.4
  - @memberjunction/ai-ollama@6.2.0-edge.4
  - @memberjunction/ai-siliconflow@6.2.0-edge.4
  - @memberjunction/ai-zhipu@6.2.0-edge.4
  - @memberjunction/ai-xai@6.2.0-edge.4
  - @memberjunction/work-queue-server@6.2.0-edge.4
  - @memberjunction/remote-browser-selfhost@6.2.0-edge.4
  - @memberjunction/ai-vectors-memory@6.2.0-edge.4
  - @memberjunction/ai-vectors-memory-server@6.2.0-edge.4
  - @memberjunction/ai-vectors-qdrant@6.2.0-edge.4
  - @memberjunction/ai-vectors-sqlserver@6.2.0-edge.4
  - @memberjunction/ai-vectors-pgvector@6.2.0-edge.4
  - @memberjunction/archiving-action@6.2.0-edge.4
  - @memberjunction/auth-providers@6.2.0-edge.4
  - @memberjunction/data-context-server@6.2.0-edge.4
  - @memberjunction/rubrics-base@6.2.0-edge.4
  - @memberjunction/server-extensions-core@6.2.0-edge.4
  - @memberjunction/work-queue-samples@6.2.0-edge.4
  - @memberjunction/esignature-docusign@6.2.0-edge.4
  - @memberjunction/esignature-dropboxsign@6.2.0-edge.4
  - @memberjunction/esignature-pandadoc@6.2.0-edge.4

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

- 49e0bd8: Add the MemberJunction Durable Work Queue and Messaging Framework:
  - **Core & Data Layer**: Transport-neutral queue contracts, database schema and entities for transports, topics, subscriptions, messages, deliveries, and deduplication ledger, backed by guarded-write stored procedures (`spWorkQueue*`) with SQL Server and PostgreSQL support.
  - **Transports**: Native Database transport driver, consumer, and operator; AWS transport (`@memberjunction/work-queue-aws` with SNS topic publishing, SQS FIFO consumer, visibility-timeout leases, dead-letter redrive, binding validation, and LocalStack conformance); and in-memory reference transport.
  - **Runtime & Host**: Competing-consumer `WorkQueueHost` (supporting continuous daemon and one-shot `RunOnce` container modes), `WorkQueueSweeper` (handling lease expiry and retention purging under a distributed sweep lock), REST publish endpoint (`POST /work-queue/topics/{topic}/messages` with API-key and scope authorization), and seven Remote Operations for operator control (`WorkQueue.GetSubscriptionStats`, `ReplayDeadLetter`, `DiscardDelivery`, `ValidateBindings`, etc.).
  - **Operator Surface**: Explorer `WorkQueueDashboard` with Overview, Dead Letters (envelope/payload inspection and replay/discard), Partitions (blocked, in-flight, and idle keys), and Bindings validation tabs, plus a new "Work Queue" application record.
  - **Tooling & Samples**: `mj queue` CLI commands (stats, dead-letters, partitions, replay, discard, backlog, work, export-topology, import-bindings, validate-bindings) and `@memberjunction/work-queue-samples` (`HelloWorldHandler` with sample topologies).

### Patch Changes

- 28df136: In-memory vector search is faster, keeps its index current incrementally, and on a server no longer blocks the event loop.

  **`@memberjunction/ai-vectors-memory`** (browser-safe; same public API)
  - **Packed storage.** Vectors are stored in one contiguous typed array with cached norms, not a `Map` of number arrays. `float64` (the default) gives results bit-identical to before. `new SimpleVectorService({ Precision: 'float32' })` halves the memory for embeddings. Results are re-scored with the same kernels, so `FindNearest`, `FindSimilar`, `FindAboveThreshold`, K-Means and DBSCAN return exactly what they did before.
  - **Faster kernels.** Cosine, euclidean and dot product scans are specialised per precision and reuse cached norms. In JavaScript alone, a top-10 cosine search over 20,000 × 1,536 vectors drops from 80 ms to 65 ms. With a metadata filter it drops from 12 ms to 9 ms.
  - **Async variants.** `FindNearestAsync`, `KMeansClusterAsync` and `DBSCANClusterAsync` let a registered `BaseVectorAccelerator` run the work elsewhere. Without one they run in-process.
  - **Incremental index cache.** `SimpleVectorServiceProvider` applies entity saves and deletes to a loaded index in place instead of discarding it. Patching one row takes about 0.2 ms; the old rebuild re-read and re-parsed every row, about 4.4 s of parsing alone for 20,000 vectors. A remote invalidate without record data is re-read in one batched query, once per user an index was loaded as. A stale index keeps serving while it reloads. `InvalidateIndex` now also supersedes a load already in flight, so the next query cannot be answered from rows read before the invalidate.
  - **`SimpleVectorDatabase` no longer serves one user's cached rows to another.** Rows are read as the calling user, but the parsed index was reused whenever the row count matched. A user who could see a different set of rows of the same size got the first user's rows. The cache is now reused only when the rows' keys, `__mj_UpdatedAt` values and vector presence, and the index config, all match. A row whose vector size differs from the rest is now skipped, with one log line, instead of failing every query. An empty query vector now returns a failure response instead of throwing.
  - **`SimpleVectorDatabase` applies metadata filters.** `QueryIndex` used to ignore `filter`, so a search scope's `MetadataFilter` — including a tenant push-down — had no effect on this driver. It is now evaluated in memory (`$eq $ne $gt $gte $lt $lte $in $nin $exists $and $or`), and a filter it cannot apply fails the query instead of running unfiltered. The evaluator is exported as `CompileMetadataFilter`. The driver now also reports `IsReadOnly = true` and `RequiresAPIKey = false`, and `ListVectorIDs` returns the contract's `NextPaginationToken` (it returned `NextCursor`); `SimpleVectorServiceProvider.ListVectorIDs` had the same bug.
  - **Fixes.** A query whose dimensions differ from the index, or an unknown metric, is logged once rather than once per row. `GetVector` and `ExportVectors` return copies, never live storage.

  **`@memberjunction/ai-vectors-memory-server`** (new, server-only)

  Registers a `WorkerPoolVectorAccelerator`. Under 32 concurrent searches the longest event-loop stall drops from 2.5 s to 13 ms. Stores are allocated in `SharedArrayBuffer`, so large searches and clustering run on a worker-thread pool without copying. Exact searches use the optional `usearch` native SIMD backend, but only when its candidate set can be proven complete. Otherwise they fall back to JavaScript. Opt-in HNSW approximate search (`MJ_VECTOR_ANN=1`) is available for very large cosine indexes. Every failure degrades to in-process work. The browser-manifest leakage gate denies the package.

  **`@memberjunction/core-entities-server`.** When the embedder returns an empty vector or throws, `MJQueryEntityServer` now clears the stored vector (both columns and the model ID) and logs the error, as `MJTagEntityServer` already did, instead of keeping a vector computed from the previous text. The save still succeeds.

  **Consumers.** `AIEngine` (notes, examples), `TagEngine` and `QueryEngineServer` use `float32` storage and `FindNearestAsync`. `ClusteringEngine` uses the async clustering methods. `@memberjunction/server-bootstrap` loads the server accelerator, so a standard MJAPI gets it with no configuration.

- Updated dependencies [25bb295]
- Updated dependencies [dfe40a4]
- Updated dependencies
- Updated dependencies [49e0bd8]
- Updated dependencies [3023468]
- Updated dependencies [131f3c4]
- Updated dependencies [0f04590]
- Updated dependencies [54f4bc1]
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
- Updated dependencies [d046715]
- Updated dependencies [60bd774]
- Updated dependencies [35da130]
- Updated dependencies [72e082b]
- Updated dependencies [28c92e0]
- Updated dependencies [997fe44]
- Updated dependencies [3204a32]
- Updated dependencies [a8e162d]
- Updated dependencies [1595b7d]
- Updated dependencies [d0a8dbf]
- Updated dependencies [fbad999]
- Updated dependencies [4840fff]
- Updated dependencies [ec97ad4]
- Updated dependencies [8db8973]
- Updated dependencies [b1b6d3d]
- Updated dependencies [eeee8d4]
- Updated dependencies [28df136]
- Updated dependencies [49e0bd8]
  - @memberjunction/core-entities@6.2.0-edge.3
  - @memberjunction/core@6.2.0-edge.3
  - @memberjunction/core-entities-server@6.2.0-edge.3
  - @memberjunction/generic-database-provider@6.2.0-edge.3
  - @memberjunction/server@6.2.0-edge.3
  - @memberjunction/codegen-lib@6.2.0-edge.3
  - @memberjunction/ai-vectors-memory@6.2.0-edge.3
  - @memberjunction/ai-engine-base@6.2.0-edge.3
  - @memberjunction/tag-engine-base@6.2.0-edge.3
  - @memberjunction/core-actions@6.2.0-edge.3
  - @memberjunction/ai-agents@6.2.0-edge.3
  - @memberjunction/computer-use-engine@6.2.0-edge.3
  - @memberjunction/ai-bridge-livekit@6.2.0-edge.3
  - @memberjunction/ai-prompts@6.2.0-edge.3
  - @memberjunction/testing-engine@6.2.0-edge.3
  - @memberjunction/testing-integration@6.2.0-edge.3
  - @memberjunction/ai-gemini@6.2.0-edge.3
  - @memberjunction/ai-vertex@6.2.0-edge.3
  - @memberjunction/ai-anthropic@6.2.0-edge.3
  - @memberjunction/rubrics@6.2.0-edge.3
  - @memberjunction/ai-openai@6.2.0-edge.3
  - @memberjunction/ai-bridge-server@6.2.0-edge.3
  - @memberjunction/ai-core-plus@6.2.0-edge.3
  - @memberjunction/actions-base@6.2.0-edge.3
  - @memberjunction/task-graph@6.2.0-edge.3
  - @memberjunction/ai-bridge-twilio@6.2.0-edge.3
  - @memberjunction/ai-bridge-vonage@6.2.0-edge.3
  - @memberjunction/ai-bridge-ringcentral@6.2.0-edge.3
  - @memberjunction/ai-vectors-memory-server@6.2.0-edge.3
  - @memberjunction/work-queue-engine@6.2.0-edge.3
  - @memberjunction/work-queue-server@6.2.0-edge.3
  - @memberjunction/work-queue-samples@6.2.0-edge.3
  - @memberjunction/ai-agent-harness@6.2.0-edge.3
  - @memberjunction/predictive-studio@6.2.0-edge.3
  - @memberjunction/ai-assemblyai@6.2.0-edge.3
  - @memberjunction/ai-azure@6.2.0-edge.3
  - @memberjunction/ai-bedrock@6.2.0-edge.3
  - @memberjunction/ai-betty@6.2.0-edge.3
  - @memberjunction/ai-betty-bot@6.2.0-edge.3
  - @memberjunction/ai-blackforestlabs@6.2.0-edge.3
  - @memberjunction/ai-cerebras@6.2.0-edge.3
  - @memberjunction/ai-cohere@6.2.0-edge.3
  - @memberjunction/ai-deepinfra@6.2.0-edge.3
  - @memberjunction/ai-elevenlabs@6.2.0-edge.3
  - @memberjunction/ai-fireworks@6.2.0-edge.3
  - @memberjunction/ai-groq@6.2.0-edge.3
  - @memberjunction/ai-heygen@6.2.0-edge.3
  - @memberjunction/ai-huggingface@6.2.0-edge.3
  - @memberjunction/ai-inception@6.2.0-edge.3
  - @memberjunction/ai-inworld@6.2.0-edge.3
  - @memberjunction/ai-lmstudio@6.2.0-edge.3
  - @memberjunction/ai-llamacpp@6.2.0-edge.3
  - @memberjunction/ai-local-embeddings@6.2.0-edge.3
  - @memberjunction/ai-minimax@6.2.0-edge.3
  - @memberjunction/ai-mistral@6.2.0-edge.3
  - @memberjunction/ai-ollama@6.2.0-edge.3
  - @memberjunction/ai-openrouter@6.2.0-edge.3
  - @memberjunction/ai-recommendations-rex@6.2.0-edge.3
  - @memberjunction/ai-siliconflow@6.2.0-edge.3
  - @memberjunction/ai-zhipu@6.2.0-edge.3
  - @memberjunction/ai-xai@6.2.0-edge.3
  - @memberjunction/remote-browser-server@6.2.0-edge.3
  - @memberjunction/ai-reranker@6.2.0-edge.3
  - @memberjunction/ai-vector-dupe@6.2.0-edge.3
  - @memberjunction/actions@6.2.0-edge.3
  - @memberjunction/action-runtime-host@6.2.0-edge.3
  - @memberjunction/communication-ms-graph@6.2.0-edge.3
  - @memberjunction/content-autotagging@6.2.0-edge.3
  - @memberjunction/queue@6.2.0-edge.3
  - @memberjunction/messaging-adapters@6.2.0-edge.3
  - @memberjunction/record-set-processor@6.2.0-edge.3
  - @memberjunction/search-engine@6.2.0-edge.3
  - @memberjunction/templates@6.2.0-edge.3
  - @memberjunction/ai-agent-manager@6.2.0-edge.3
  - @memberjunction/ai-form-builder@6.2.0-edge.3
  - @memberjunction/ai-segmentation@6.2.0-edge.3
  - @memberjunction/ai-vectors-pinecone@6.2.0-edge.3
  - @memberjunction/database-designer-actions@6.2.0-edge.3
  - @memberjunction/database-designer-core@6.2.0-edge.3
  - @memberjunction/feature-pipelines@6.2.0-edge.3
  - @memberjunction/ai-bridge-teams@6.2.0-edge.3
  - @memberjunction/actions-apollo@6.2.0-edge.3
  - @memberjunction/actions-bizapps-accounting@6.2.0-edge.3
  - @memberjunction/actions-bizapps-crm@6.2.0-edge.3
  - @memberjunction/actions-bizapps-formbuilders@6.2.0-edge.3
  - @memberjunction/actions-bizapps-lms@6.2.0-edge.3
  - @memberjunction/actions-bizapps-social@6.2.0-edge.3
  - @memberjunction/actions-content-autotag@6.2.0-edge.3
  - @memberjunction/archiving-engine@6.2.0-edge.3
  - @memberjunction/communication-types@6.2.0-edge.3
  - @memberjunction/entity-communications-base@6.2.0-edge.3
  - @memberjunction/communication-sendgrid@6.2.0-edge.3
  - @memberjunction/doc-utils@6.2.0-edge.3
  - @memberjunction/encryption@6.2.0-edge.3
  - @memberjunction/external-data-sources@6.2.0-edge.3
  - @memberjunction/external-data-source-databricks@6.2.0-edge.3
  - @memberjunction/external-data-source-mongodb@6.2.0-edge.3
  - @memberjunction/external-data-source-mysql@6.2.0-edge.3
  - @memberjunction/external-data-source-oracle@6.2.0-edge.3
  - @memberjunction/external-data-source-postgres@6.2.0-edge.3
  - @memberjunction/external-data-source-sqlserver@6.2.0-edge.3
  - @memberjunction/external-data-source-snowflake@6.2.0-edge.3
  - @memberjunction/integration-actions@6.2.0-edge.3
  - @memberjunction/integration-engine@6.2.0-edge.3
  - @memberjunction/storage@6.2.0-edge.3
  - @memberjunction/react-linter@6.2.0-edge.3
  - @memberjunction/record-cloning@6.2.0-edge.3
  - @memberjunction/record-comparison@6.2.0-edge.3
  - @memberjunction/scheduling-actions@6.2.0-edge.3
  - @memberjunction/scheduling-engine-base@6.2.0-edge.3
  - @memberjunction/scheduling-engine@6.2.0-edge.3
  - @memberjunction/web-search-engine@6.2.0-edge.3
  - @memberjunction/esignature@6.2.0-edge.3
  - @memberjunction/geo-core@6.2.0-edge.3
  - @memberjunction/remote-browser-selfhost@6.2.0-edge.3
  - @memberjunction/ai-vectors-qdrant@6.2.0-edge.3
  - @memberjunction/ai-vectors-sqlserver@6.2.0-edge.3
  - @memberjunction/ai-vectors-pgvector@6.2.0-edge.3
  - @memberjunction/archiving-action@6.2.0-edge.3
  - @memberjunction/auth-providers@6.2.0-edge.3
  - @memberjunction/data-context-server@6.2.0-edge.3
  - @memberjunction/record-cloning-base@6.2.0-edge.3
  - @memberjunction/rubrics-base@6.2.0-edge.3
  - @memberjunction/server-extensions-core@6.2.0-edge.3
  - @memberjunction/esignature-docusign@6.2.0-edge.3
  - @memberjunction/esignature-dropboxsign@6.2.0-edge.3
  - @memberjunction/esignature-pandadoc@6.2.0-edge.3
  - @memberjunction/ai-provider-bundle@6.2.0-edge.3
  - @memberjunction/dynamic-packages@6.2.0-edge.3

## 6.2.0-edge.2

### Minor Changes

- 4d647e6: Add Rubrics, a core way to score any record against a published set of weighted criteria.

  What ships:
  - Schema for rubrics, versions, criteria, scales, anchors, bands, evaluations, and score rows, plus layered consensus views. Published versions are frozen. Raw writes to a frozen row throw 51101–51110. A draft version delete is an `INSTEAD OF DELETE` trigger. `MJ: Test Rubrics` is deprecated in metadata.
  - `RubricScoring` and `RubricVersionDiff` in `@memberjunction/rubrics-base`. The outcome ladder is Incomplete, NotApplicableFailure, GateFailed, Passed or BelowThreshold, then Scored. The publish base is the highest Published or Retired version.
  - `@memberjunction/rubrics`: LLM, agent, deterministic, and human evaluators. Actions are Evaluate Record Against Rubric, Get Rubric, Get Rubric Subject, Get Rubric Consensus, Create Rubric Draft, and Submit Human Rubric. Create Rubric Draft and the architect import do not publish. The evaluation agent does not call Get Rubric Consensus.
  - Presentational widgets in `@memberjunction/ng-rubrics`, Explorer forms, and a Rubrics application. The agent form has a Rubrics tab.
  - Six guide-example rubrics stay Draft. Seven agent rubrics publish at 1.0.0 and bind to their agents. Marketing Agent is not bound. Shipped self-check links and the sampling job stay Disabled. A test that already has an `llm-judge` oracle keeps it.
  - Testing: rubric resolution, a `rubric` oracle, judge calibration, per-criterion spread on `--flaky-check`, `mj rubric`, and `mj test promote-criteria`. `Test.RubricID` and `TestSuite.RubricID` select a rubric. `TestSuiteRun.Score` is stored.
  - The deterministic integration bundle is IT98 at sequence 49.

  `GeneratePluralName` keeps the head of a name verbatim and pluralizes only the tail, preserving that tail's case. A linear scan finds the tail, so `user_profile` and `userProfile` no longer produce the same view name, a leading character such as Ä stays on the head, and `Contact Person` pluralizes to `Contact People`. The base view for a criterion is `vwRubricCriteria`.

### Patch Changes

- 513e608: Add pipeline type picker, capability-aware output filtering and validation, Decision-specific constraint editors, and type badges for Feature Pipelines. What each pipeline type can produce is now one rule set, shared by the server, the builder and the save check. A Decision pipeline reads enum values and descriptions from its own entity's fields only; before, it read them from any entity with a field of the same name. An enum reads field metadata only when it sets FromFieldMetadata or lists no values, and only a type that needs listed values (Decision) requires them.

  A Record Process now refuses at save an Infer pipeline its type cannot run, on both tiers and every save path, through the shared MJRecordProcessEntityExtended; the Record Process form also refuses while the builder reports errors. The builder loads and edits CaptureReasoning, and keeps Watermark. Its pickers now show the saved pipeline type, prompt, entity document, target and constraint, not the first option, and a placeholder when the saved value is not offered.

- 2ceedb4: Register the record-cloning classes at startup: the server bootstraps depend on `@memberjunction/record-cloning` and load its `RecordClone.*` remote operations (and, through them, the `Clone` record-process work type). All three register the new `MJ: Record Clone Logs` and `MJ: Record Clone Log Items` entity classes.
- Updated dependencies [7b4142e]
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
- Updated dependencies [4b680f9]
- Updated dependencies [660ef45]
- Updated dependencies [8fd1c46]
- Updated dependencies [1580f34]
- Updated dependencies [ed77dd7]
- Updated dependencies [21f9e15]
- Updated dependencies [28fdf22]
- Updated dependencies [4248fb3]
- Updated dependencies [72d8a40]
- Updated dependencies [664baea]
- Updated dependencies [672b4c6]
- Updated dependencies [f3c6161]
- Updated dependencies [0e5ad68]
- Updated dependencies [35ffb95]
- Updated dependencies [5148534]
- Updated dependencies [50ba290]
- Updated dependencies [ffb3c0f]
- Updated dependencies [cf97480]
- Updated dependencies [0adaf76]
- Updated dependencies [5ee02db]
- Updated dependencies [ce1a5c3]
- Updated dependencies [513e608]
- Updated dependencies [ef43cf3]
- Updated dependencies [1d38a22]
- Updated dependencies [b03a928]
- Updated dependencies [ea4080e]
- Updated dependencies [b44c7cf]
- Updated dependencies [0d61b53]
- Updated dependencies [26c0178]
- Updated dependencies [594f2e0]
- Updated dependencies [7e57b48]
- Updated dependencies [861cbf0]
- Updated dependencies [9096523]
- Updated dependencies [705ab4e]
- Updated dependencies [e51ce8a]
- Updated dependencies [96daca8]
- Updated dependencies [aa912ca]
- Updated dependencies [f3fa01e]
- Updated dependencies [3276daa]
- Updated dependencies [d6fd68d]
- Updated dependencies [d0cea53]
- Updated dependencies [d4e30c3]
- Updated dependencies [e9ab27b]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [e78341e]
- Updated dependencies [55c1c58]
- Updated dependencies [7e57b48]
- Updated dependencies [14e2a3a]
- Updated dependencies [5986939]
- Updated dependencies [200e634]
- Updated dependencies [7408dbb]
- Updated dependencies [4d647e6]
- Updated dependencies [7bcba8c]
- Updated dependencies [c35f7e5]
- Updated dependencies [808c8c8]
- Updated dependencies [bb33c77]
- Updated dependencies [7e57b48]
- Updated dependencies [369e229]
- Updated dependencies [d13cf6b]
- Updated dependencies [2854a2e]
- Updated dependencies [74b3e69]
  - @memberjunction/actions-bizapps-accounting@6.2.0-edge.2
  - @memberjunction/ai-agents@6.2.0-edge.2
  - @memberjunction/ai-core-plus@6.2.0-edge.2
  - @memberjunction/messaging-adapters@6.2.0-edge.2
  - @memberjunction/ai-agent-manager@6.2.0-edge.2
  - @memberjunction/core@6.2.0-edge.2
  - @memberjunction/computer-use-engine@6.2.0-edge.2
  - @memberjunction/ai-prompts@6.2.0-edge.2
  - @memberjunction/ai-openai@6.2.0-edge.2
  - @memberjunction/ai-elevenlabs@6.2.0-edge.2
  - @memberjunction/ai-groq@6.2.0-edge.2
  - @memberjunction/ai-heygen@6.2.0-edge.2
  - @memberjunction/ai-vector-dupe@6.2.0-edge.2
  - @memberjunction/content-autotagging@6.2.0-edge.2
  - @memberjunction/search-engine@6.2.0-edge.2
  - @memberjunction/core-actions@6.2.0-edge.2
  - @memberjunction/core-entities@6.2.0-edge.2
  - @memberjunction/ai-reranker@6.2.0-edge.2
  - @memberjunction/server@6.2.0-edge.2
  - @memberjunction/codegen-lib@6.2.0-edge.2
  - @memberjunction/ai-cohere@6.2.0-edge.2
  - @memberjunction/testing-engine@6.2.0-edge.2
  - @memberjunction/feature-pipelines@6.2.0-edge.2
  - @memberjunction/record-set-processor@6.2.0-edge.2
  - @memberjunction/ai-local-embeddings@6.2.0-edge.2
  - @memberjunction/ai-ollama@6.2.0-edge.2
  - @memberjunction/core-entities-server@6.2.0-edge.2
  - @memberjunction/actions-content-autotag@6.2.0-edge.2
  - @memberjunction/task-graph@6.2.0-edge.2
  - @memberjunction/ai-openrouter@6.2.0-edge.2
  - @memberjunction/generic-database-provider@6.2.0-edge.2
  - @memberjunction/record-cloning-base@6.2.0-edge.2
  - @memberjunction/record-cloning@6.2.0-edge.2
  - @memberjunction/testing-integration@6.2.0-edge.2
  - @memberjunction/actions@6.2.0-edge.2
  - @memberjunction/ai-agent-harness@6.2.0-edge.2
  - @memberjunction/rubrics@6.2.0-edge.2
  - @memberjunction/rubrics-base@6.2.0-edge.2
  - @memberjunction/scheduling-engine@6.2.0-edge.2
  - @memberjunction/ai-engine-base@6.2.0-edge.2
  - @memberjunction/database-designer-core@6.2.0-edge.2
  - @memberjunction/ai-form-builder@6.2.0-edge.2
  - @memberjunction/predictive-studio@6.2.0-edge.2
  - @memberjunction/action-runtime-host@6.2.0-edge.2
  - @memberjunction/ai-segmentation@6.2.0-edge.2
  - @memberjunction/templates@6.2.0-edge.2
  - @memberjunction/database-designer-actions@6.2.0-edge.2
  - @memberjunction/tag-engine-base@6.2.0-edge.2
  - @memberjunction/ai-recommendations-rex@6.2.0-edge.2
  - @memberjunction/ai-bridge-livekit@6.2.0-edge.2
  - @memberjunction/ai-bridge-ringcentral@6.2.0-edge.2
  - @memberjunction/ai-bridge-teams@6.2.0-edge.2
  - @memberjunction/ai-bridge-twilio@6.2.0-edge.2
  - @memberjunction/ai-bridge-vonage@6.2.0-edge.2
  - @memberjunction/ai-bridge-server@6.2.0-edge.2
  - @memberjunction/remote-browser-selfhost@6.2.0-edge.2
  - @memberjunction/remote-browser-server@6.2.0-edge.2
  - @memberjunction/ai-vectors-memory@6.2.0-edge.2
  - @memberjunction/ai-vectors-pinecone@6.2.0-edge.2
  - @memberjunction/ai-vectors-qdrant@6.2.0-edge.2
  - @memberjunction/ai-vectors-sqlserver@6.2.0-edge.2
  - @memberjunction/ai-vectors-pgvector@6.2.0-edge.2
  - @memberjunction/actions-apollo@6.2.0-edge.2
  - @memberjunction/actions-base@6.2.0-edge.2
  - @memberjunction/actions-bizapps-crm@6.2.0-edge.2
  - @memberjunction/actions-bizapps-formbuilders@6.2.0-edge.2
  - @memberjunction/actions-bizapps-lms@6.2.0-edge.2
  - @memberjunction/actions-bizapps-social@6.2.0-edge.2
  - @memberjunction/archiving-action@6.2.0-edge.2
  - @memberjunction/archiving-engine@6.2.0-edge.2
  - @memberjunction/auth-providers@6.2.0-edge.2
  - @memberjunction/communication-types@6.2.0-edge.2
  - @memberjunction/entity-communications-base@6.2.0-edge.2
  - @memberjunction/communication-ms-graph@6.2.0-edge.2
  - @memberjunction/communication-sendgrid@6.2.0-edge.2
  - @memberjunction/doc-utils@6.2.0-edge.2
  - @memberjunction/encryption@6.2.0-edge.2
  - @memberjunction/external-data-sources@6.2.0-edge.2
  - @memberjunction/external-data-source-databricks@6.2.0-edge.2
  - @memberjunction/external-data-source-mongodb@6.2.0-edge.2
  - @memberjunction/external-data-source-mysql@6.2.0-edge.2
  - @memberjunction/external-data-source-oracle@6.2.0-edge.2
  - @memberjunction/external-data-source-postgres@6.2.0-edge.2
  - @memberjunction/external-data-source-sqlserver@6.2.0-edge.2
  - @memberjunction/external-data-source-snowflake@6.2.0-edge.2
  - @memberjunction/integration-actions@6.2.0-edge.2
  - @memberjunction/integration-engine@6.2.0-edge.2
  - @memberjunction/data-context-server@6.2.0-edge.2
  - @memberjunction/queue@6.2.0-edge.2
  - @memberjunction/storage@6.2.0-edge.2
  - @memberjunction/react-linter@6.2.0-edge.2
  - @memberjunction/record-comparison@6.2.0-edge.2
  - @memberjunction/scheduling-actions@6.2.0-edge.2
  - @memberjunction/scheduling-engine-base@6.2.0-edge.2
  - @memberjunction/server-extensions-core@6.2.0-edge.2
  - @memberjunction/web-search-engine@6.2.0-edge.2
  - @memberjunction/esignature@6.2.0-edge.2
  - @memberjunction/geo-core@6.2.0-edge.2
  - @memberjunction/ai-anthropic@6.2.0-edge.2
  - @memberjunction/ai-assemblyai@6.2.0-edge.2
  - @memberjunction/ai-azure@6.2.0-edge.2
  - @memberjunction/ai-bedrock@6.2.0-edge.2
  - @memberjunction/ai-betty@6.2.0-edge.2
  - @memberjunction/ai-betty-bot@6.2.0-edge.2
  - @memberjunction/ai-blackforestlabs@6.2.0-edge.2
  - @memberjunction/ai-cerebras@6.2.0-edge.2
  - @memberjunction/ai-deepinfra@6.2.0-edge.2
  - @memberjunction/ai-fireworks@6.2.0-edge.2
  - @memberjunction/ai-gemini@6.2.0-edge.2
  - @memberjunction/ai-huggingface@6.2.0-edge.2
  - @memberjunction/ai-inception@6.2.0-edge.2
  - @memberjunction/ai-inworld@6.2.0-edge.2
  - @memberjunction/ai-lmstudio@6.2.0-edge.2
  - @memberjunction/ai-llamacpp@6.2.0-edge.2
  - @memberjunction/ai-minimax@6.2.0-edge.2
  - @memberjunction/ai-mistral@6.2.0-edge.2
  - @memberjunction/ai-siliconflow@6.2.0-edge.2
  - @memberjunction/ai-vertex@6.2.0-edge.2
  - @memberjunction/ai-zhipu@6.2.0-edge.2
  - @memberjunction/ai-xai@6.2.0-edge.2
  - @memberjunction/ai-provider-bundle@6.2.0-edge.2
  - @memberjunction/esignature-docusign@6.2.0-edge.2
  - @memberjunction/esignature-dropboxsign@6.2.0-edge.2
  - @memberjunction/esignature-pandadoc@6.2.0-edge.2
  - @memberjunction/dynamic-packages@6.2.0-edge.2

## 6.2.0-edge.1

### Patch Changes

- 48f77ea: Add `@memberjunction/ai-betty` — a `BaseLLM` provider for **Betty**, the MJ-native
  organization-scoped assistant, registered as `BettyLLM`.

  This sits **alongside** `@memberjunction/ai-betty-bot` rather than replacing it. The two target
  different services with different wire protocols: `BettyBotLLM` exchanges its key for a JWT at
  `POST /settings` and posts `{ input }` to `POST /response`; `BettyLLM` uses the API key directly as
  a bearer and posts `{ message, conversationId }` to `POST /messages`.

  **No breaking change.** `@memberjunction/ai-betty-bot` is untouched, so no existing deployment has
  to move and nobody needs to be contacted or given a deadline. Both can run in one instance;
  migrating a deployment is repointing one `AIModelVendor.DriverClass` from `BettyBotLLM` to
  `BettyLLM`, and rolling back is repointing it back.

  A separate driver class rather than a configuration mode on the existing one, because
  `GetAIAPIKey()` is keyed by driver class — one class serving both protocols would read a single
  `AI_VENDOR_API_KEY__BETTYBOTLLM` for two unrelated services, and a misconfiguration would silently
  send a customer's key to the wrong host.

  Configuration: `BETTY_API_BASE_URL` (required, no default — Betty is deployed per customer, so a
  default risks answering from the wrong tenant) and `AI_VENDOR_API_KEY__BETTYLLM`.

  Notes:
  - Citations keep the legacy response shape (`choices[1]` formatted, `choices[2]` raw JSON with
    `finish_reason: 'references_json'`), so anything already parsing `BettyBotLLM` output survives a
    `DriverClass` repoint.
  - Multi-turn is handled correctly. The legacy provider uses `messages.find(m => m.role === user)`,
    which returns the _first_ match and silently discards follow-ups; this provider sends the latest
    user turn and passes the earlier ones as advisory, non-authorizing `context.text`.
  - Streaming is not implemented yet (`SupportsStreaming` is `false`). The API does support SSE via
    `Accept: text/event-stream`, so this is a follow-up rather than a dead end.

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
- Updated dependencies [48f77ea]
- Updated dependencies [a3539d2]
- Updated dependencies [41274aa]
- Updated dependencies [5da3ad2]
- Updated dependencies [67f6c85]
- Updated dependencies [eb3a8d3]
- Updated dependencies [e1dd673]
- Updated dependencies [bde8832]
- Updated dependencies [520bd09]
- Updated dependencies [520bd09]
- Updated dependencies [307da67]
- Updated dependencies [7110019]
- Updated dependencies [9d4a28a]
- Updated dependencies [a7da50b]
- Updated dependencies [1d43161]
- Updated dependencies [52633b4]
- Updated dependencies [519d6b2]
- Updated dependencies [7110019]
- Updated dependencies [f2a4171]
- Updated dependencies [e482249]
- Updated dependencies [37e2f6b]
- Updated dependencies [17cc774]
- Updated dependencies [80905a1]
- Updated dependencies [6b08ebf]
- Updated dependencies [351ba9f]
- Updated dependencies [c4993f3]
  - @memberjunction/ai-elevenlabs@6.2.0-edge.1
  - @memberjunction/core-entities@6.2.0-edge.1
  - @memberjunction/ai-deepinfra@6.2.0-edge.1
  - @memberjunction/ai-siliconflow@6.2.0-edge.1
  - @memberjunction/ai-provider-bundle@6.2.0-edge.1
  - @memberjunction/ai-agent-harness@6.2.0-edge.1
  - @memberjunction/ai-agents@6.2.0-edge.1
  - @memberjunction/ai-core-plus@6.2.0-edge.1
  - @memberjunction/ai-prompts@6.2.0-edge.1
  - @memberjunction/core-entities-server@6.2.0-edge.1
  - @memberjunction/server@6.2.0-edge.1
  - @memberjunction/ai-betty@6.2.0-edge.1
  - @memberjunction/core@6.2.0-edge.1
  - @memberjunction/actions-base@6.2.0-edge.1
  - @memberjunction/actions@6.2.0-edge.1
  - @memberjunction/task-graph@6.2.0-edge.1
  - @memberjunction/storage@6.2.0-edge.1
  - @memberjunction/auth-providers@6.2.0-edge.1
  - @memberjunction/ai-anthropic@6.2.0-edge.1
  - @memberjunction/codegen-lib@6.2.0-edge.1
  - @memberjunction/action-runtime-host@6.2.0-edge.1
  - @memberjunction/actions-apollo@6.2.0-edge.1
  - @memberjunction/actions-bizapps-accounting@6.2.0-edge.1
  - @memberjunction/actions-bizapps-formbuilders@6.2.0-edge.1
  - @memberjunction/ai-agent-manager@6.2.0-edge.1
  - @memberjunction/ai-blackforestlabs@6.2.0-edge.1
  - @memberjunction/ai-bridge-livekit@6.2.0-edge.1
  - @memberjunction/ai-bridge-ringcentral@6.2.0-edge.1
  - @memberjunction/ai-bridge-server@6.2.0-edge.1
  - @memberjunction/ai-bridge-teams@6.2.0-edge.1
  - @memberjunction/ai-bridge-twilio@6.2.0-edge.1
  - @memberjunction/ai-bridge-vonage@6.2.0-edge.1
  - @memberjunction/ai-cerebras@6.2.0-edge.1
  - @memberjunction/ai-cohere@6.2.0-edge.1
  - @memberjunction/ai-groq@6.2.0-edge.1
  - @memberjunction/ai-lmstudio@6.2.0-edge.1
  - @memberjunction/ai-local-embeddings@6.2.0-edge.1
  - @memberjunction/ai-ollama@6.2.0-edge.1
  - @memberjunction/ai-reranker@6.2.0-edge.1
  - @memberjunction/ai-vectors-pinecone@6.2.0-edge.1
  - @memberjunction/communication-ms-graph@6.2.0-edge.1
  - @memberjunction/communication-types@6.2.0-edge.1
  - @memberjunction/computer-use-engine@6.2.0-edge.1
  - @memberjunction/content-autotagging@6.2.0-edge.1
  - @memberjunction/core-actions@6.2.0-edge.1
  - @memberjunction/database-designer-core@6.2.0-edge.1
  - @memberjunction/dynamic-packages@6.2.0-edge.1
  - @memberjunction/esignature@6.2.0-edge.1
  - @memberjunction/esignature-docusign@6.2.0-edge.1
  - @memberjunction/esignature-dropboxsign@6.2.0-edge.1
  - @memberjunction/esignature-pandadoc@6.2.0-edge.1
  - @memberjunction/external-data-source-mongodb@6.2.0-edge.1
  - @memberjunction/external-data-sources@6.2.0-edge.1
  - @memberjunction/generic-database-provider@6.2.0-edge.1
  - @memberjunction/integration-engine@6.2.0-edge.1
  - @memberjunction/messaging-adapters@6.2.0-edge.1
  - @memberjunction/predictive-studio@6.2.0-edge.1
  - @memberjunction/react-linter@6.2.0-edge.1
  - @memberjunction/record-set-processor@6.2.0-edge.1
  - @memberjunction/remote-browser-server@6.2.0-edge.1
  - @memberjunction/search-engine@6.2.0-edge.1
  - @memberjunction/server-extensions-core@6.2.0-edge.1
  - @memberjunction/tag-engine-base@6.2.0-edge.1
  - @memberjunction/templates@6.2.0-edge.1
  - @memberjunction/testing-engine@6.2.0-edge.1
  - @memberjunction/testing-integration@6.2.0-edge.1
  - @memberjunction/web-search-engine@6.2.0-edge.1
  - @memberjunction/ai-form-builder@6.2.0-edge.1
  - @memberjunction/ai-segmentation@6.2.0-edge.1
  - @memberjunction/ai-vector-dupe@6.2.0-edge.1
  - @memberjunction/queue@6.2.0-edge.1
  - @memberjunction/ai-engine-base@6.2.0-edge.1
  - @memberjunction/ai-assemblyai@6.2.0-edge.1
  - @memberjunction/ai-azure@6.2.0-edge.1
  - @memberjunction/ai-bedrock@6.2.0-edge.1
  - @memberjunction/ai-betty-bot@6.2.0-edge.1
  - @memberjunction/ai-fireworks@6.2.0-edge.1
  - @memberjunction/ai-gemini@6.2.0-edge.1
  - @memberjunction/ai-heygen@6.2.0-edge.1
  - @memberjunction/ai-huggingface@6.2.0-edge.1
  - @memberjunction/ai-inception@6.2.0-edge.1
  - @memberjunction/ai-inworld@6.2.0-edge.1
  - @memberjunction/ai-llamacpp@6.2.0-edge.1
  - @memberjunction/ai-minimax@6.2.0-edge.1
  - @memberjunction/ai-mistral@6.2.0-edge.1
  - @memberjunction/ai-openai@6.2.0-edge.1
  - @memberjunction/ai-openrouter@6.2.0-edge.1
  - @memberjunction/ai-recommendations-rex@6.2.0-edge.1
  - @memberjunction/ai-vertex@6.2.0-edge.1
  - @memberjunction/ai-zhipu@6.2.0-edge.1
  - @memberjunction/ai-xai@6.2.0-edge.1
  - @memberjunction/database-designer-actions@6.2.0-edge.1
  - @memberjunction/actions-bizapps-crm@6.2.0-edge.1
  - @memberjunction/actions-bizapps-lms@6.2.0-edge.1
  - @memberjunction/actions-bizapps-social@6.2.0-edge.1
  - @memberjunction/actions-content-autotag@6.2.0-edge.1
  - @memberjunction/archiving-engine@6.2.0-edge.1
  - @memberjunction/entity-communications-base@6.2.0-edge.1
  - @memberjunction/communication-sendgrid@6.2.0-edge.1
  - @memberjunction/doc-utils@6.2.0-edge.1
  - @memberjunction/encryption@6.2.0-edge.1
  - @memberjunction/external-data-source-databricks@6.2.0-edge.1
  - @memberjunction/external-data-source-mysql@6.2.0-edge.1
  - @memberjunction/external-data-source-oracle@6.2.0-edge.1
  - @memberjunction/external-data-source-postgres@6.2.0-edge.1
  - @memberjunction/external-data-source-sqlserver@6.2.0-edge.1
  - @memberjunction/external-data-source-snowflake@6.2.0-edge.1
  - @memberjunction/integration-actions@6.2.0-edge.1
  - @memberjunction/record-comparison@6.2.0-edge.1
  - @memberjunction/scheduling-actions@6.2.0-edge.1
  - @memberjunction/scheduling-engine-base@6.2.0-edge.1
  - @memberjunction/scheduling-engine@6.2.0-edge.1
  - @memberjunction/geo-core@6.2.0-edge.1
  - @memberjunction/remote-browser-selfhost@6.2.0-edge.1
  - @memberjunction/ai-vectors-memory@6.2.0-edge.1
  - @memberjunction/ai-vectors-qdrant@6.2.0-edge.1
  - @memberjunction/ai-vectors-sqlserver@6.2.0-edge.1
  - @memberjunction/ai-vectors-pgvector@6.2.0-edge.1
  - @memberjunction/archiving-action@6.2.0-edge.1
  - @memberjunction/data-context-server@6.2.0-edge.1

## 6.2.0-edge.0

### Patch Changes

- Updated dependencies [abf8778]
- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
- Updated dependencies [b518dfa]
- Updated dependencies [37891d3]
- Updated dependencies [6ad6434]
- Updated dependencies [666c4e6]
- Updated dependencies [ee5c033]
- Updated dependencies [ce55864]
- Updated dependencies [662d47e]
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
- Updated dependencies [5df9486]
- Updated dependencies [f48dffc]
- Updated dependencies [630bb88]
- Updated dependencies [7658d68]
- Updated dependencies [44faf83]
- Updated dependencies [58faa68]
- Updated dependencies [bfd67c6]
- Updated dependencies [575bfae]
- Updated dependencies [e6c8f53]
- Updated dependencies [a17a228]
- Updated dependencies [6e6e3f1]
- Updated dependencies [ee1f0d9]
- Updated dependencies [2cd8411]
- Updated dependencies [d61b425]
- Updated dependencies [104125c]
- Updated dependencies [5513c2a]
- Updated dependencies [7fe994a]
- Updated dependencies [8d1a373]
- Updated dependencies [b2a9ba1]
- Updated dependencies [8a5d2c0]
- Updated dependencies [3d633ed]
- Updated dependencies [e7a0efe]
- Updated dependencies [e962151]
- Updated dependencies [af57e8d]
- Updated dependencies [2c590b0]
- Updated dependencies [666c4e6]
- Updated dependencies [fc3da91]
  - @memberjunction/ai-agents@6.2.0-edge.0
  - @memberjunction/core-actions@6.2.0-edge.0
  - @memberjunction/actions-base@6.2.0-edge.0
  - @memberjunction/core-entities@6.2.0-edge.0
  - @memberjunction/ai-prompts@6.2.0-edge.0
  - @memberjunction/ai-core-plus@6.2.0-edge.0
  - @memberjunction/server@6.2.0-edge.0
  - @memberjunction/codegen-lib@6.2.0-edge.0
  - @memberjunction/core@6.2.0-edge.0
  - @memberjunction/generic-database-provider@6.2.0-edge.0
  - @memberjunction/computer-use-engine@6.2.0-edge.0
  - @memberjunction/testing-engine@6.2.0-edge.0
  - @memberjunction/ai-vector-dupe@6.2.0-edge.0
  - @memberjunction/content-autotagging@6.2.0-edge.0
  - @memberjunction/record-set-processor@6.2.0-edge.0
  - @memberjunction/ai-gemini@6.2.0-edge.0
  - @memberjunction/remote-browser-server@6.2.0-edge.0
  - @memberjunction/ai-openai@6.2.0-edge.0
  - @memberjunction/predictive-studio@6.2.0-edge.0
  - @memberjunction/actions@6.2.0-edge.0
  - @memberjunction/messaging-adapters@6.2.0-edge.0
  - @memberjunction/ai-engine-base@6.2.0-edge.0
  - @memberjunction/search-engine@6.2.0-edge.0
  - @memberjunction/task-graph@6.2.0-edge.0
  - @memberjunction/web-search-engine@6.2.0-edge.0
  - @memberjunction/ai-agent-harness@6.2.0-edge.0
  - @memberjunction/ai-agent-manager@6.2.0-edge.0
  - @memberjunction/database-designer-core@6.2.0-edge.0
  - @memberjunction/ai-form-builder@6.2.0-edge.0
  - @memberjunction/action-runtime-host@6.2.0-edge.0
  - @memberjunction/scheduling-engine@6.2.0-edge.0
  - @memberjunction/actions-content-autotag@6.2.0-edge.0
  - @memberjunction/database-designer-actions@6.2.0-edge.0
  - @memberjunction/actions-apollo@6.2.0-edge.0
  - @memberjunction/actions-bizapps-accounting@6.2.0-edge.0
  - @memberjunction/actions-bizapps-crm@6.2.0-edge.0
  - @memberjunction/actions-bizapps-formbuilders@6.2.0-edge.0
  - @memberjunction/actions-bizapps-lms@6.2.0-edge.0
  - @memberjunction/actions-bizapps-social@6.2.0-edge.0
  - @memberjunction/archiving-action@6.2.0-edge.0
  - @memberjunction/encryption@6.2.0-edge.0
  - @memberjunction/integration-actions@6.2.0-edge.0
  - @memberjunction/core-entities-server@6.2.0-edge.0
  - @memberjunction/scheduling-actions@6.2.0-edge.0
  - @memberjunction/ai-anthropic@6.2.0-edge.0
  - @memberjunction/ai-assemblyai@6.2.0-edge.0
  - @memberjunction/ai-azure@6.2.0-edge.0
  - @memberjunction/ai-bedrock@6.2.0-edge.0
  - @memberjunction/ai-betty-bot@6.2.0-edge.0
  - @memberjunction/ai-blackforestlabs@6.2.0-edge.0
  - @memberjunction/ai-cerebras@6.2.0-edge.0
  - @memberjunction/ai-cohere@6.2.0-edge.0
  - @memberjunction/ai-elevenlabs@6.2.0-edge.0
  - @memberjunction/ai-fireworks@6.2.0-edge.0
  - @memberjunction/ai-groq@6.2.0-edge.0
  - @memberjunction/ai-heygen@6.2.0-edge.0
  - @memberjunction/ai-huggingface@6.2.0-edge.0
  - @memberjunction/ai-inception@6.2.0-edge.0
  - @memberjunction/ai-inworld@6.2.0-edge.0
  - @memberjunction/ai-lmstudio@6.2.0-edge.0
  - @memberjunction/ai-llamacpp@6.2.0-edge.0
  - @memberjunction/ai-local-embeddings@6.2.0-edge.0
  - @memberjunction/ai-minimax@6.2.0-edge.0
  - @memberjunction/ai-mistral@6.2.0-edge.0
  - @memberjunction/ai-ollama@6.2.0-edge.0
  - @memberjunction/ai-openrouter@6.2.0-edge.0
  - @memberjunction/ai-recommendations-rex@6.2.0-edge.0
  - @memberjunction/ai-vertex@6.2.0-edge.0
  - @memberjunction/ai-zhipu@6.2.0-edge.0
  - @memberjunction/ai-xai@6.2.0-edge.0
  - @memberjunction/ai-bridge-server@6.2.0-edge.0
  - @memberjunction/ai-reranker@6.2.0-edge.0
  - @memberjunction/communication-ms-graph@6.2.0-edge.0
  - @memberjunction/queue@6.2.0-edge.0
  - @memberjunction/templates@6.2.0-edge.0
  - @memberjunction/ai-segmentation@6.2.0-edge.0
  - @memberjunction/ai-vectors-pinecone@6.2.0-edge.0
  - @memberjunction/tag-engine-base@6.2.0-edge.0
  - @memberjunction/ai-bridge-livekit@6.2.0-edge.0
  - @memberjunction/ai-bridge-ringcentral@6.2.0-edge.0
  - @memberjunction/ai-bridge-teams@6.2.0-edge.0
  - @memberjunction/ai-bridge-twilio@6.2.0-edge.0
  - @memberjunction/ai-bridge-vonage@6.2.0-edge.0
  - @memberjunction/archiving-engine@6.2.0-edge.0
  - @memberjunction/communication-types@6.2.0-edge.0
  - @memberjunction/entity-communications-base@6.2.0-edge.0
  - @memberjunction/communication-sendgrid@6.2.0-edge.0
  - @memberjunction/doc-utils@6.2.0-edge.0
  - @memberjunction/external-data-sources@6.2.0-edge.0
  - @memberjunction/external-data-source-databricks@6.2.0-edge.0
  - @memberjunction/external-data-source-mongodb@6.2.0-edge.0
  - @memberjunction/external-data-source-mysql@6.2.0-edge.0
  - @memberjunction/external-data-source-oracle@6.2.0-edge.0
  - @memberjunction/external-data-source-postgres@6.2.0-edge.0
  - @memberjunction/external-data-source-sqlserver@6.2.0-edge.0
  - @memberjunction/external-data-source-snowflake@6.2.0-edge.0
  - @memberjunction/integration-engine@6.2.0-edge.0
  - @memberjunction/storage@6.2.0-edge.0
  - @memberjunction/react-linter@6.2.0-edge.0
  - @memberjunction/record-comparison@6.2.0-edge.0
  - @memberjunction/scheduling-engine-base@6.2.0-edge.0
  - @memberjunction/testing-integration@6.2.0-edge.0
  - @memberjunction/esignature@6.2.0-edge.0
  - @memberjunction/geo-core@6.2.0-edge.0
  - @memberjunction/remote-browser-selfhost@6.2.0-edge.0
  - @memberjunction/ai-vectors-memory@6.2.0-edge.0
  - @memberjunction/ai-vectors-qdrant@6.2.0-edge.0
  - @memberjunction/ai-vectors-sqlserver@6.2.0-edge.0
  - @memberjunction/ai-vectors-pgvector@6.2.0-edge.0
  - @memberjunction/auth-providers@6.2.0-edge.0
  - @memberjunction/data-context-server@6.2.0-edge.0
  - @memberjunction/server-extensions-core@6.2.0-edge.0
  - @memberjunction/ai-provider-bundle@6.2.0-edge.0
  - @memberjunction/esignature-docusign@6.2.0-edge.0
  - @memberjunction/esignature-dropboxsign@6.2.0-edge.0
  - @memberjunction/esignature-pandadoc@6.2.0-edge.0
  - @memberjunction/dynamic-packages@6.2.0-edge.0

## 6.1.0

### Minor Changes

- ee15cf7: Add AI Persona foundation schema (`AIPersona`, `AIPersonaVendor`, `AIModelPersona`, `AIAgentPersona`) and strongly typed JSONType interfaces (`IAIPersonaStyleDescriptors`, `IAIPersonaVendorSettings`, `IAIAgentPersonaStyleOverride`).
  - Introduce `AIPersona` catalog table with deterministic global name uniqueness for cross-modality catalog curation.
  - Introduce `AIPersonaVendor` for concrete vendor and modality bindings with typed `VendorSettingsObject` (`IAIPersonaVendorSettings` with native ElevenLabs settings).
  - Introduce `AIModelPersona` for model availability and priority sequences.
  - Introduce `AIAgentPersona` for agent persona assignments with filtered unique index `UQ_AIAgentPersona_OneDefaultPerAgent` and typed `StyleOverrideObject` (`IAIAgentPersonaStyleOverride`).
  - Add strongly-typed `<Field>Object` accessors in `MJAIPersonaEntity`, `MJAIPersonaVendorEntity`, and `MJAIAgentPersonaEntity`.
  - Scope CodeGen remote operations emission to `includeSchemas` and partition core vs non-core operations.

- 00a2483: Introduces Identity Claims infrastructure in MemberJunction core for guest record claiming, account linking, and invite verification workflows (#4012).
  - Schema & Entities: Adds `IdentityClaimType` and `IdentityClaim` entities with lifecycle state transitions (`Pending`, `Claimed`, `Expired`, `Revoked`).
  - Pluggable Driver Substrate: Supports custom claim handler implementations via `BaseIdentityClaimDriver` and `@RegisterClass`.
  - Server Engine: `IdentityClaimEngineServer` handles cryptographic claim creation, SHA-256 token hashing at rest, timing-safe token verification, email notifications via MJ Communications framework with HTML escaping, configurable email providers, polymorphic entity resolution, and atomic claim redemption.

- a16f0db: <!-- Bump type is `minor`, not `major`, even though this IS a breaking change. The repo sits
       at an unpublished 6.0.0 (nothing above 5.51.0 is on npm) and 6.0.0 is itself the era open
       that carries the 6.x breaking changes — so this ships *inside* it. Under the fixed group
       and changesets pre-mode, a `major` here resolves to 7.0.0-edge.0 and burns the entire 6.x
       era in one release; verified by running `changeset version`. publish.yml's era gate only
       hard-fails *unsuffixed* versions, so `7.0.0-edge.0` would sail through it. Use `major`
       only once 6.x has actually shipped and you mean to open 7. -->

  **BREAKING (6.x): remove the 36 vendor connectors from `@memberjunction/integration-connectors`.**

  Every one of them was a duplicate — the same class shipped from both this monorepo and the
  [MemberJunction/Integrations](https://github.com/MemberJunction/Integrations) repo, where each connector
  is a self-contained Open App (`@memberjunction/connector-<vendor>`) with its own versioning, changesets,
  metadata, CI gates and seed migrations for SQL Server **and** PostgreSQL. The Integrations copy is the
  one that ships to customers; keeping a second copy here meant fixing everything twice and letting the
  two drift. The Integrations repo is now the single source of truth, and connectors version independently
  of the MJ core release train.

  Removed: Aptify, Blackbaud, ConstantContact, Cvent, DynamicsDataverse, FileFeed, Fonteva, GrowthZone,
  Hivebrite, HubSpot, iMIS, MJToMJ, MagnetMail, Mailchimp, MemberSuite, NeonCRM, NetForum, NetSuite,
  NimbleAMS, Novi, ORCID, OpenWater, PathLMS, PheedLoop, PropFuel, QuickBooks, Rasa, Reach360,
  RelationalDB, Rhythm, SageIntacct, Salesforce, SharePoint, Wicket, WildApricot, YourMembership — plus
  their unit tests, fixtures and the `generate-integration-actions.ts` CLI that existed only to instantiate
  them.

  **What remains** is the three External Data Source connector base classes —
  `BaseExternalDataSourceConnector`, `BaseSqlExternalDataSourceConnector` and
  `BaseDocumentDataSourceConnector`. These are _not_ duplicated: six shipped Open Apps (SQL Server,
  PostgreSQL, MySQL, Oracle, Snowflake, MongoDB) import them from this package rather than carrying their
  own copy, so the package stays — reduced to that shared layer.

  **Migration.** Install the Open App for each connector you use. Its seed migration writes the _same_
  `__mj.Integration` row (same hardcoded ID as the original monorepo seed) with `ClassName` and
  `ImportPath` re-pointed to the connector's npm package, so existing `CompanyIntegration` records keep
  working. Direct imports change from `@memberjunction/integration-connectors` to
  `@memberjunction/connector-<vendor>`. **A deployment that upgrades to 6.x without installing the
  corresponding Open App will have catalog rows pointing at a package that no longer contains those
  classes, and those integrations will fail to resolve.** Applied migrations under `migrations/v5/**` are
  untouched — the re-point happens forward, through each Open App's own migration.

  **The same-ID re-point holds for 16 of the 24 monorepo-seeded integrations, but NOT for seven of them.**
  Comparing every `spCreateIntegration` seed in `migrations/v5/**` against every Open App seed in the
  Integrations repo, these seven do not re-point an existing row and need a manual step before or during a
  6.x upgrade:

  | Integration      | monorepo seed                   | Open App seed                   | what happens on install                                  |
  | ---------------- | ------------------------------- | ------------------------------- | -------------------------------------------------------- |
  | Mailchimp        | `987FA1B5-…` `Mailchimp`        | `D9C7F5B4-…` `mailchimp`        | **install fails** — `UQ_Integration_Name` violation      |
  | Blackbaud        | `2BBF275A-…` `Blackbaud`        | `0159550E-…` `blackbaud`        | **install fails** — same, collation is `CI`              |
  | HubSpot          | `3DD4C246-…` `HubSpot`          | `71EC4CCB-…` `HubSpot`          | **install fails** — same                                 |
  | MagnetMail       | `7F9BD70C-…` `MagnetMail`       | `98A49146-…` `magnetmail`       | **install fails** — same                                 |
  | Wild Apricot     | `4FB2B6BF-…` `Wild Apricot`     | `FE1334F6-…` `Wild Apricot`     | **install fails** — same                                 |
  | Constant Contact | `16B66076-…` `Constant Contact` | `65BB124A-…` `constant-contact` | installs a **second** row; the original silently dangles |
  | File Feed        | `D26F22CE-…` `File Feed`        | _(no seed migration at all)_    | nothing re-points it; the row dangles                    |

  For the five collision cases the Open App migration aborts on `UQ_Integration_Name`, so the connector
  cannot be installed at all until the pre-existing row is renamed or removed; for the last two the install
  succeeds but leaves the original row pointing at the emptied package. Repointing those seven rows —
  either by aligning the Open App seed IDs or by a forward re-point migration — is a prerequisite for the
  6.x cut, not an upgrade footnote.

  Also in this change:
  - `@memberjunction/server-bootstrap` drops its `@memberjunction/integration-connectors` dependency and
    the 35 corresponding entries from its generated class-registration manifest. That dependency existed
    solely to statically pin `@RegisterClass` classes against tree-shaking; the remaining base classes are
    abstract and register nothing, so it no longer served a purpose.
  - `@memberjunction/integration-connectors` drops `jsonwebtoken`, `mssql`, `zod` and
    `@memberjunction/global`, none of which the remaining source imports.
  - `packages/Integration/docs/connector-development.md` and `INTEGRATION_ACTIONS.md` now direct new
    connector work to the Integrations repo, with a table mapping each monorepo convention to its Open App
    equivalent (including the registration-key change from the bare class symbol to the npm package name).

- 394d276: Phase 0 of the unified workflow DAG engine program (plan: PR #3456) — retires three dead or superseded subsystems so the **Workflow** name is freed for the program's user-facing vocabulary, and so the task-graph engine isn't built alongside a parallel, non-functioning orchestration model.

  **Eleven tables dropped** — the Skip v1-era workflow schema (`Workflow`, `WorkflowRun`, `WorkflowEngine`), the Skip v1-era report artifact (`Report`, `ReportCategory`, `ReportSnapshot`, `ReportUserState`, `ReportVersion`), the legacy `ScheduledAction` / `ScheduledActionParam` pair, and the report-era `OutputTriggerType`. All were verified dead or superseded: nothing outside generated code read the workflow tables, the `Reports` resource type named a `DriverClass` (`ReportResource`) that exists nowhere in the repo, and the legacy scheduled-action cron due-check is mathematically always-false so authored schedules could never fire.

  **Breaking — the report execution surface is gone.** `RunReport` was already marked `@deprecated` ("Reports are no longer supported... Interactive Components and Artifacts are replacements") and read `vwReports`, which this migration drops. Removed: `IRunReportProvider`, the `RunReport` class, `RunReportParams` / `RunReportResult`, `BaseEntity.RunReportProviderToUse`, `BaseAngularComponent.RunReportToUse`, `GraphQLDataProvider.GetReportData`, the `GetReportData` GraphQL query and `CreateReportFromConversationDetailID` mutation, and the `GET /reports/:reportId` REST endpoint. Accepted deliberately in the open v6 breaking-change window. Consumers should use Interactive Components and Artifacts.

  **Scheduled Actions are superseded by Scheduled Jobs, and the UI moved with them.** Contrary to the original plan's read, the entities were live authoring surface: four Knowledge Hub / AI dashboards created and read them. Those surfaces now author a `MJ: Scheduled Jobs` row of type **Action** — the same work, executed by `ActionScheduledJobDriver`, with the action and its parameters carried in the job's `Configuration` JSON rather than in child parameter rows. `ContentSource.ScheduledActionID` becomes `ContentSource.ScheduledJobID`. A shared `action-scheduled-job` helper in `ng-dashboards` owns the mapping so it isn't triplicated across surfaces.

  **Also removed:** the `@memberjunction/scheduled-actions` and `@memberjunction/scheduled-actions-server` packages (nothing depended on either), the `MJScheduledActionEntityExtended` subclass, the "coming soon" Scheduled Actions placeholder dashboard, and the Explorer report wiring (route, `TabService.OpenReport`, `NavigationService.OpenReport`, resource-type map entry, home-pin matcher, and the dashboard add-item Reports branch).

- ac96bb6: Empty turbo's global hash, and make every in-repo `mj` invocation resolve.

  `hashOfInternalDependencies` — a hash over every non-gitignored file in the root manifest's
  workspace-dependency closure — is an input to _every_ task hash in the repo. The root
  `package.json` declared three `workspace:*` devDependencies (`cli`,
  `integration-test-suite`, `server-bootstrap-lite`) whose combined closure was 154 of 310
  packages, so editing any file in any of them invalidated all 310, builds and tests alike.
  Task-level `inputs` cannot reach this; it is upstream of them. Removing the three drops a
  one-file edit from 310/310 to 37/310 (`AI/Agents`) and 8/310 (Explorer dashboards).

  Removing them also removes the workspace-root `node_modules/.bin/mj` that a number of things
  quietly resolved through. Every consumer is repaired:
  - The 15 root scripts, plus `check:ui-layers`, `check:standards` and `test:integration`, now
    call `node packages/MJCLI/bin/run.js` directly.
  - `mj.config.cjs`'s `checkModules` used a bare specifier that only worked via the symlink the
    devDependency created. `check-module-loader.ts` _collects_ load failures rather than
    throwing, so this would have silently degraded `mj test` to "Unknown integration check
    bundle". Now an absolute `__dirname`-based path, asserted by `sibling-parity.test.ts`.
  - Seven `prebuild`/`postbuild` hooks across `ng-bootstrap`, `ng-bootstrap-lite`,
    `ng-explorer-core`, `server-bootstrap` and `server-bootstrap-lite` ran bare `mj codegen
manifest` behind `|| echo 'Warning: …'`, so a lost CLI exits 0 and the build proceeds
    against a stale class-registration manifest — a new `@RegisterClass` class never reaches it
    and tree-shaking then drops it from bundled apps. Each now calls the workspace entry point
    by path. Deliberately not a `@memberjunction/cli` devDependency: `ng-explorer-core` has six
    dependents and `ng-bootstrap` two, so a devDep there would take a CLI edit from 6/310 to
    12/310 invalidated packages, and `cli` itself depends on `server-bootstrap-lite`, where it
    would be a build-graph cycle. A path call adds no graph edge.
  - `a2aserver`, `ai-mcp-server` and `mj_codegen_api` ran bare `mj` in a fallback-less
    `prestart`, exiting 127 where no global CLI existed and silently resolving a version-skewed
    one where it did. Each now declares `@memberjunction/cli` — leaf packages only, so
    `hashOfInternalDependencies` stays `""`.
  - `pg-migrations.yml` invoked `npx mj` at four sites. With no root bin `npx` falls through to
    the npm registry, where the package named `mj` is unrelated mongodb-js tooling — in a job
    holding database credentials, in a workflow that does not trigger on `package.json`, so it
    would have stayed silent until the next release-time PG run.

  A new `check-mj-cli-resolution.mjs` gate in the `guards` job permits only the two forms that
  actually resolve, so this cannot regress silently again.

  `@memberjunction/testing-cli` carries a comment-only change to `check-module-loader.ts`
  documenting why MJ's own root config cannot use a bare specifier while an adopter's can.

  ***

  **On the level:** this is `minor` to satisfy `check:changeset`, not because anything touches
  the database. The branch adds no migration and edits no declarative metadata. The only file
  it changes under `metadata/` is `metadata/CLAUDE.md` — an instruction document, part of the
  repo-wide `npx mj` → `pnpm mj` rewrite — and the gate's trigger is `/^metadata\/.+/`, which
  matches any path under that directory including Markdown. The rule's own justification for
  metadata-⇒-minor is that "metadata counts as a migration because it becomes one" via the
  release-time `mj sync push`; a `CLAUDE.md` never becomes one. Under permanent pre mode a
  stray `minor` moves no version, so the cost is meaning rather than digits — hence this note,
  so the next reader does not take it as precedent. Narrowing that pattern to exclude
  Markdown belongs in its own PR against the gate.

### Patch Changes

- 41b0d28: Load Open App server packages in every MJ process, not only MJAPI (#4199).

  `mj sync push` (and `mj app …`, `mj test`, the MCP/A2A servers, the integration-test bootstrap)
  never imported an installed app's server package, so `Metadata.GetEntityObject` handed back a
  generic `BaseEntity` for the app's entities and every custom `Save()`, validation rule and
  lifecycle hook was silently skipped — while MJ core's own server subclasses, loaded through the
  lite manifest, did run. New `@memberjunction/dynamic-packages` extracts the loader (and the
  host-anchored import) out of `server-bootstrap` into a package with no MJ runtime dependencies,
  and each host is now one `LoadDynamicPackages({ processId })` call. ServerBootstrap consumes it
  with two deliberate behaviour changes: it no longer attempts to import the Angular forms package
  into Node, and when an `mj-app.json` sits beside its `mj.config.cjs` (an Open App repo running its
  own dev host) it now loads that app's server packages and resolver paths too.

  `dynamicPackages.server[]` stays the single list `mj app install` writes; when both it and an
  `mj-app.json` name a package, the config entry decides `Enabled` and scoping while the manifest's
  on-disk location remains the resolution fallback. Entries gain optional
  `Processes` / `ExcludeProcesses` (process IDs or prefixes: `cli`, `cli:sync`, `cli:sync:push`,
  `mjapi`, `mcp`, …) and the section gains an optional `policy` map, so a package can be scoped to
  just `mj sync` or switched off for `mj migrate`. `MJ_DYNAMIC_PACKAGES=none` and the global CLI
  flag `--no-app-packages` (declared in `--help`) disable loading for one run — for app packages AND the
  host's own generated packages; MJ core's classes still load from the manifest. The `mj` prerun hook
  publishes its process id through `MJ_DYNAMIC_PACKAGES_PROCESS` so the nested `ai-cli` /
  `testing-cli` bootstraps apply the same scoping and policy. A package already loaded in the process
  is handed back from cache without re-running its startup export. New guide:
  `guides/DYNAMIC_PACKAGE_LOADING_GUIDE.md`. `mj sync push` now warns, once per entity,
  when it is about to write with a `BaseEntity` because no subclass is registered.

- 6bb2e1f: Fix Open App registration and migrations under pnpm (#3677). server-bootstrap now resolves runtime-configured packages (`dynamicPackages.server[]`, `codeGeneration.packages`) from the host application when a bare import cannot — pnpm's strict layout resolves bare specifiers from the importing package, which cannot declare runtime-known names. open-app-engine now declares the skyway packages as optionalDependencies so app migrations resolve them in every topology; a resolved provider's own load/constructor errors are no longer misreported as "provider not found".
- 394d276: Register the external agent harness adapters in the server bootstraps

  Without this, an agent of type `Harness` **silently runs as an ordinary prompt agent** in MJAPI.

  `@memberjunction/ai-agent-harness` was not a dependency of either server bootstrap, so its
  `@RegisterClass` decorators never executed in the server process. `AgentRunner` resolves the agent
  type's `DriverClass` against the `BaseAgent` registry and falls back to plain `BaseAgent` when it
  finds nothing — which does not error. The agent runs, reports success, and has no harness, no
  sandbox and no credentials.

  Adds the dependency to both bootstraps and regenerates the manifests, so `HarnessAgentType`,
  `HarnessAgentBase` and all six adapters are registered where the server actually runs.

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

- d0568e6: Auto-load Open App `serverExtensions` from packages listed in host `dynamicPackages.server[]`. Packages declare them via the `MJ_SERVER_EXTENSIONS` export or `package.json` `memberjunction.serverExtensions`; `serve()` overlays host `mj.config.cjs` `serverExtensions[]` by DriverClass so operators no longer copy Open App extension blocks into the host config.
- 8b78695: Regenerate the class-registration manifests so every one of them is on the chunked format.

  The chunked manifest format (`CLASS_REGISTRATIONS_0`, `CLASS_REGISTRATIONS_1`, …) was introduced to keep
  TypeScript from hitting TS2590 on a single union that had grown too large. Only `server-bootstrap` and
  `server-bootstrap-lite` were regenerated at the time, so the remaining manifests stayed on the old
  single-array shape and the `Build` job's manifest gate has been failing on `next` ever since.

  This regenerates all of them from a fully-built workspace. Alongside the format change the sweep picks up
  registrations that had drifted out: `MJAIUsageTypeEntity` and the `LinearPriceUnitType` /
  `PerImagePriceUnitType` / `TimePerHourPriceUnitType` / `TimePerMinutePriceUnitType` pricing unit types in the
  Angular bootstraps, and `MJEntityPermissionEntityServer` / `MJTenantFilterMiddleware` / `RateLimitMiddleware`
  from `@memberjunction/server` in the server bootstrap.

  Generated output only; no hand edits, no runtime behaviour change.

  One thing worth knowing for anyone regenerating these in future: **the manifest generator is sensitive to
  build state.** `resolveSubpathExportsDetailed()` resolves a package's lazy-loading subpaths by reading the
  `.d.ts` each `exports` entry points at, and it `continue`s past any that is missing. Run `mj codegen manifest`
  against a workspace whose `dist/` folders are absent and the subpaths silently resolve to nothing — the
  package falls through to the whole-package branch and `lazy-feature-config.ts` collapses its twelve
  per-dashboard chunks into one eager import, with no warning. Build the workspace first.

- cdd25c0: Regenerate the class-registration manifests for `AuthorizationCheckServerOperation`.

  #4185 added `AuthorizationCheckServerOperation` in `@memberjunction/core-entities`, decorated `@RegisterClass(BaseRemotableOperation, 'Authorization.Check')`, without regenerating the committed class-registration manifests. Every push to `next` since has failed the Build job's manifest freshness gate. The four bootstrap manifests now import and register the class (one more registration each), which is what `pnpm run mj:manifest` produces. Without the entry, tree-shaking can drop the operation from bundled apps and the remotable `Authorization.Check` operation silently never registers.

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

- Updated dependencies [6dbe524]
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
- Updated dependencies [10010b2]
- Updated dependencies [f5e91a7]
- Updated dependencies [405c035]
- Updated dependencies [b7819d2]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [c42c0e8]
- Updated dependencies [b9a8324]
- Updated dependencies [ff1b875]
- Updated dependencies [79483bf]
- Updated dependencies [6fd0a73]
- Updated dependencies [2a14c26]
- Updated dependencies [d735407]
- Updated dependencies [6242df1]
- Updated dependencies [22ec804]
- Updated dependencies [d430fa5]
- Updated dependencies [319a7ed]
- Updated dependencies [2f305df]
- Updated dependencies [197fdf8]
- Updated dependencies [099b4d9]
- Updated dependencies [cd520e2]
- Updated dependencies [5ef97ff]
- Updated dependencies [62e0707]
- Updated dependencies [6673f51]
- Updated dependencies [c49a34a]
- Updated dependencies [d1d74c2]
- Updated dependencies [0312b22]
- Updated dependencies [4d33bc5]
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
- Updated dependencies [e63ac04]
- Updated dependencies [b08d696]
- Updated dependencies [255d506]
- Updated dependencies [0ec1980]
- Updated dependencies [394d276]
- Updated dependencies [199eb2b]
- Updated dependencies [f80bdb7]
- Updated dependencies [407f2f7]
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
- Updated dependencies [41b0d28]
- Updated dependencies [fd0a019]
- Updated dependencies [e2ad3c0]
- Updated dependencies [9fe3019]
- Updated dependencies [24b22c9]
- Updated dependencies [5ecfdb4]
- Updated dependencies [eac9819]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [59def38]
- Updated dependencies [2412415]
- Updated dependencies [06ccfb2]
- Updated dependencies [047a80f]
- Updated dependencies [9699d0e]
- Updated dependencies [887ba9c]
- Updated dependencies [394d276]
- Updated dependencies [43f9133]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [2cc08e1]
- Updated dependencies [ddf8621]
- Updated dependencies
- Updated dependencies [29187f8]
- Updated dependencies [2d14c62]
- Updated dependencies [394d276]
- Updated dependencies [c996a56]
- Updated dependencies [de6eb14]
- Updated dependencies [b9de989]
- Updated dependencies [38d4482]
- Updated dependencies [78e2667]
- Updated dependencies [052b4c7]
- Updated dependencies [fe7bd9d]
- Updated dependencies [ada8784]
- Updated dependencies [8ec1515]
- Updated dependencies [9a905e8]
- Updated dependencies [f5ec13b]
- Updated dependencies [b832d75]
- Updated dependencies [50987c4]
- Updated dependencies [c996a56]
- Updated dependencies [d907a1b]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [102a692]
- Updated dependencies [8d880cc]
- Updated dependencies [a2c528f]
- Updated dependencies [1fa6f6b]
- Updated dependencies [806e7f2]
- Updated dependencies [55d6299]
- Updated dependencies [11de1a3]
- Updated dependencies [cefc302]
- Updated dependencies [841e6ea]
- Updated dependencies [8f63b57]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [f2fa6b3]
- Updated dependencies [8c9ed6f]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [516f4fb]
- Updated dependencies [5b30129]
- Updated dependencies [e7b4833]
- Updated dependencies [9cd81ca]
- Updated dependencies [2875f6f]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [d66a26a]
- Updated dependencies [c643ba3]
- Updated dependencies [9cce262]
- Updated dependencies [e9e9873]
- Updated dependencies [5e987a7]
- Updated dependencies [1d88e00]
- Updated dependencies [647bd71]
- Updated dependencies [e68d90d]
- Updated dependencies [8288711]
- Updated dependencies [b42c125]
- Updated dependencies [f4fedab]
- Updated dependencies [be0bdb2]
- Updated dependencies [c679e8d]
- Updated dependencies [a723521]
- Updated dependencies [5f33ca8]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [48ff99f]
- Updated dependencies [770cfca]
- Updated dependencies [ee85060]
- Updated dependencies [79afbff]
- Updated dependencies [076fa5d]
- Updated dependencies [9f73528]
- Updated dependencies [7857d8e]
- Updated dependencies [68b9cf0]
- Updated dependencies [d0eab88]
- Updated dependencies [d29d6b9]
- Updated dependencies [e3a1425]
- Updated dependencies [27e4d09]
- Updated dependencies [d90a3ea]
- Updated dependencies [d0568e6]
- Updated dependencies [23c2521]
- Updated dependencies [427fa8b]
- Updated dependencies [8e469c3]
- Updated dependencies [d10f112]
- Updated dependencies [3b6be0b]
- Updated dependencies [1fdd5d0]
- Updated dependencies [aa4fbe9]
- Updated dependencies [44fca09]
- Updated dependencies [2741d46]
- Updated dependencies [be99b35]
- Updated dependencies [048c5ce]
- Updated dependencies [0acf96e]
- Updated dependencies [8d0d45a]
- Updated dependencies [394d276]
- Updated dependencies [63bc733]
- Updated dependencies [f52be10]
- Updated dependencies [4f7f929]
- Updated dependencies [87aa62a]
- Updated dependencies [595c945]
- Updated dependencies [92f2ac9]
- Updated dependencies [ebbc4e7]
- Updated dependencies [8ad04e8]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [f5ec13b]
- Updated dependencies [98841bb]
- Updated dependencies [53c341c]
- Updated dependencies [2e2879e]
- Updated dependencies [6b971ab]
- Updated dependencies [9cbe17f]
- Updated dependencies [80fcb61]
- Updated dependencies [0aa2b91]
- Updated dependencies [9fc0e2d]
- Updated dependencies [c3557f8]
- Updated dependencies [97cbf5f]
- Updated dependencies [74e161d]
- Updated dependencies [b46330e]
- Updated dependencies [92af88b]
- Updated dependencies [fccd0b2]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [0d1f748]
- Updated dependencies [6a06c80]
- Updated dependencies [e1ebab9]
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
- Updated dependencies [6d130a5]
- Updated dependencies [3014248]
- Updated dependencies [af4bd79]
- Updated dependencies [f315e44]
- Updated dependencies [e26c866]
- Updated dependencies [0967ba7]
- Updated dependencies [f5ec13b]
- Updated dependencies [7a630ba]
- Updated dependencies [64915b9]
- Updated dependencies [de343b5]
- Updated dependencies [2741d46]
- Updated dependencies [ac7a79a]
- Updated dependencies [5fc861f]
- Updated dependencies [a09bfb5]
- Updated dependencies [c11f8c6]
- Updated dependencies [88d751d]
- Updated dependencies [1748491]
- Updated dependencies [1100077]
- Updated dependencies [b6416f4]
- Updated dependencies [45ca475]
- Updated dependencies [4cdfdcf]
- Updated dependencies [35ace7c]
- Updated dependencies [0db6105]
- Updated dependencies [d7feeae]
- Updated dependencies [7fefca2]
- Updated dependencies [bae672c]
- Updated dependencies [cda0187]
- Updated dependencies [f2f1491]
- Updated dependencies [faac5b5]
- Updated dependencies [5c1d762]
- Updated dependencies [19ca0b4]
- Updated dependencies [a1a8989]
- Updated dependencies [bc45ded]
- Updated dependencies [28cd302]
- Updated dependencies [29c3dc8]
- Updated dependencies [e76b195]
- Updated dependencies [b00a985]
- Updated dependencies [d31cba4]
- Updated dependencies [041865c]
- Updated dependencies [905820a]
- Updated dependencies [cc474d5]
- Updated dependencies [2c8fbc7]
- Updated dependencies [ca3657d]
- Updated dependencies [2262b40]
- Updated dependencies [82a8585]
- Updated dependencies [394d276]
- Updated dependencies [1bd9674]
- Updated dependencies [394d276]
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
- Updated dependencies [394d276]
- Updated dependencies [6d4182d]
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
- Updated dependencies [6cd337d]
- Updated dependencies [394d276]
- Updated dependencies [1c0d586]
  - @memberjunction/actions-bizapps-accounting@6.1.0
  - @memberjunction/actions@6.1.0
  - @memberjunction/integration-engine@6.1.0
  - @memberjunction/ai-core-plus@6.1.0
  - @memberjunction/ai-agents@6.1.0
  - @memberjunction/core@6.1.0
  - @memberjunction/core-entities@6.1.0
  - @memberjunction/scheduling-engine@6.1.0
  - @memberjunction/scheduling-engine-base@6.1.0
  - @memberjunction/ai-engine-base@6.1.0
  - @memberjunction/server@6.1.0
  - @memberjunction/codegen-lib@6.1.0
  - @memberjunction/actions-apollo@6.1.0
  - @memberjunction/storage@6.1.0
  - @memberjunction/generic-database-provider@6.1.0
  - @memberjunction/actions-bizapps-social@6.1.0
  - @memberjunction/ai-cerebras@6.1.0
  - @memberjunction/content-autotagging@6.1.0
  - @memberjunction/core-entities-server@6.1.0
  - @memberjunction/communication-types@6.1.0
  - @memberjunction/communication-ms-graph@6.1.0
  - @memberjunction/search-engine@6.1.0
  - @memberjunction/ai-azure@6.1.0
  - @memberjunction/ai-groq@6.1.0
  - @memberjunction/ai-minimax@6.1.0
  - @memberjunction/ai-mistral@6.1.0
  - @memberjunction/ai-ollama@6.1.0
  - @memberjunction/ai-openrouter@6.1.0
  - @memberjunction/ai-zhipu@6.1.0
  - @memberjunction/ai-openai@6.1.0
  - @memberjunction/core-actions@6.1.0
  - @memberjunction/external-data-source-databricks@6.1.0
  - @memberjunction/task-graph@6.1.0
  - @memberjunction/ai-prompts@6.1.0
  - @memberjunction/testing-engine@6.1.0
  - @memberjunction/react-linter@6.1.0
  - @memberjunction/dynamic-packages@6.1.0
  - @memberjunction/testing-integration@6.1.0
  - @memberjunction/ai-elevenlabs@6.1.0
  - @memberjunction/ai-assemblyai@6.1.0
  - @memberjunction/ai-gemini@6.1.0
  - @memberjunction/ai-inworld@6.1.0
  - @memberjunction/actions-base@6.1.0
  - @memberjunction/ai-agent-harness@6.1.0
  - @memberjunction/geo-core@6.1.0
  - @memberjunction/auth-providers@6.1.0
  - @memberjunction/messaging-adapters@6.1.0
  - @memberjunction/ai-xai@6.1.0
  - @memberjunction/ai-huggingface@6.1.0
  - @memberjunction/ai-anthropic@6.1.0
  - @memberjunction/ai-lmstudio@6.1.0
  - @memberjunction/ai-inception@6.1.0
  - @memberjunction/actions-bizapps-formbuilders@6.1.0
  - @memberjunction/doc-utils@6.1.0
  - @memberjunction/ai-betty-bot@6.1.0
  - @memberjunction/ai-heygen@6.1.0
  - @memberjunction/ai-recommendations-rex@6.1.0
  - @memberjunction/server-extensions-core@6.1.0
  - @memberjunction/ai-vector-dupe@6.1.0
  - @memberjunction/archiving-engine@6.1.0
  - @memberjunction/record-set-processor@6.1.0
  - @memberjunction/predictive-studio@6.1.0
  - @memberjunction/queue@6.1.0
  - @memberjunction/actions-bizapps-lms@6.1.0
  - @memberjunction/communication-sendgrid@6.1.0
  - @memberjunction/ai-blackforestlabs@6.1.0
  - @memberjunction/remote-browser-server@6.1.0
  - @memberjunction/ai-agent-manager@6.1.0
  - @memberjunction/ai-vectors-memory@6.1.0
  - @memberjunction/scheduling-actions@6.1.0
  - @memberjunction/ai-vectors-pinecone@6.1.0
  - @memberjunction/actions-content-autotag@6.1.0
  - @memberjunction/database-designer-actions@6.1.0
  - @memberjunction/ai-form-builder@6.1.0
  - @memberjunction/computer-use-engine@6.1.0
  - @memberjunction/actions-bizapps-crm@6.1.0
  - @memberjunction/action-runtime-host@6.1.0
  - @memberjunction/archiving-action@6.1.0
  - @memberjunction/integration-actions@6.1.0
  - @memberjunction/database-designer-core@6.1.0
  - @memberjunction/ai-reranker@6.1.0
  - @memberjunction/ai-segmentation@6.1.0
  - @memberjunction/templates@6.1.0
  - @memberjunction/tag-engine-base@6.1.0
  - @memberjunction/ai-bedrock@6.1.0
  - @memberjunction/ai-cohere@6.1.0
  - @memberjunction/ai-fireworks@6.1.0
  - @memberjunction/ai-llamacpp@6.1.0
  - @memberjunction/ai-local-embeddings@6.1.0
  - @memberjunction/ai-vertex@6.1.0
  - @memberjunction/ai-bridge-livekit@6.1.0
  - @memberjunction/ai-bridge-ringcentral@6.1.0
  - @memberjunction/ai-bridge-teams@6.1.0
  - @memberjunction/ai-bridge-twilio@6.1.0
  - @memberjunction/ai-bridge-vonage@6.1.0
  - @memberjunction/ai-bridge-server@6.1.0
  - @memberjunction/remote-browser-selfhost@6.1.0
  - @memberjunction/ai-vectors-qdrant@6.1.0
  - @memberjunction/ai-vectors-sqlserver@6.1.0
  - @memberjunction/ai-vectors-pgvector@6.1.0
  - @memberjunction/entity-communications-base@6.1.0
  - @memberjunction/encryption@6.1.0
  - @memberjunction/external-data-sources@6.1.0
  - @memberjunction/external-data-source-mongodb@6.1.0
  - @memberjunction/external-data-source-mysql@6.1.0
  - @memberjunction/external-data-source-oracle@6.1.0
  - @memberjunction/external-data-source-postgres@6.1.0
  - @memberjunction/external-data-source-sqlserver@6.1.0
  - @memberjunction/external-data-source-snowflake@6.1.0
  - @memberjunction/data-context-server@6.1.0
  - @memberjunction/record-comparison@6.1.0
  - @memberjunction/esignature@6.1.0
  - @memberjunction/esignature-docusign@6.1.0
  - @memberjunction/esignature-dropboxsign@6.1.0
  - @memberjunction/esignature-pandadoc@6.1.0
  - @memberjunction/ai-provider-bundle@6.1.0

## 6.1.0-edge.7

### Minor Changes

- ee15cf7: Add AI Persona foundation schema (`AIPersona`, `AIPersonaVendor`, `AIModelPersona`, `AIAgentPersona`) and strongly typed JSONType interfaces (`IAIPersonaStyleDescriptors`, `IAIPersonaVendorSettings`, `IAIAgentPersonaStyleOverride`).
  - Introduce `AIPersona` catalog table with deterministic global name uniqueness for cross-modality catalog curation.
  - Introduce `AIPersonaVendor` for concrete vendor and modality bindings with typed `VendorSettingsObject` (`IAIPersonaVendorSettings` with native ElevenLabs settings).
  - Introduce `AIModelPersona` for model availability and priority sequences.
  - Introduce `AIAgentPersona` for agent persona assignments with filtered unique index `UQ_AIAgentPersona_OneDefaultPerAgent` and typed `StyleOverrideObject` (`IAIAgentPersonaStyleOverride`).
  - Add strongly-typed `<Field>Object` accessors in `MJAIPersonaEntity`, `MJAIPersonaVendorEntity`, and `MJAIAgentPersonaEntity`.
  - Scope CodeGen remote operations emission to `includeSchemas` and partition core vs non-core operations.

### Patch Changes

- Updated dependencies [a987913]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [099b4d9]
- Updated dependencies [c996a56]
- Updated dependencies [c996a56]
- Updated dependencies [8f63b57]
- Updated dependencies [5e987a7]
- Updated dependencies [076fa5d]
- Updated dependencies [44fca09]
- Updated dependencies [cf2484c]
- Updated dependencies [97aefcc]
- Updated dependencies [45ca475]
- Updated dependencies [4cdfdcf]
- Updated dependencies [35ace7c]
- Updated dependencies [88f8898]
- Updated dependencies [7fcdc2d]
  - @memberjunction/core-entities@6.1.0-edge.7
  - @memberjunction/ai-engine-base@6.1.0-edge.7
  - @memberjunction/ai-agents@6.1.0-edge.7
  - @memberjunction/server@6.1.0-edge.7
  - @memberjunction/codegen-lib@6.1.0-edge.7
  - @memberjunction/core@6.1.0-edge.7
  - @memberjunction/generic-database-provider@6.1.0-edge.7
  - @memberjunction/core-entities-server@6.1.0-edge.7
  - @memberjunction/testing-integration@6.1.0-edge.7
  - @memberjunction/storage@6.1.0-edge.7
  - @memberjunction/content-autotagging@6.1.0-edge.7
  - @memberjunction/search-engine@6.1.0-edge.7
  - @memberjunction/ai-anthropic@6.1.0-edge.7
  - @memberjunction/ai-openai@6.1.0-edge.7
  - @memberjunction/ai-gemini@6.1.0-edge.7
  - @memberjunction/ai-cerebras@6.1.0-edge.7
  - @memberjunction/ai-groq@6.1.0-edge.7
  - @memberjunction/ai-lmstudio@6.1.0-edge.7
  - @memberjunction/ai-inception@6.1.0-edge.7
  - @memberjunction/testing-engine@6.1.0-edge.7
  - @memberjunction/ai-prompts@6.1.0-edge.7
  - @memberjunction/ai-core-plus@6.1.0-edge.7
  - @memberjunction/server-extensions-core@6.1.0-edge.7
  - @memberjunction/messaging-adapters@6.1.0-edge.7
  - @memberjunction/ai-agent-harness@6.1.0-edge.7
  - @memberjunction/ai-agent-manager@6.1.0-edge.7
  - @memberjunction/database-designer-actions@6.1.0-edge.7
  - @memberjunction/database-designer-core@6.1.0-edge.7
  - @memberjunction/ai-form-builder@6.1.0-edge.7
  - @memberjunction/tag-engine-base@6.1.0-edge.7
  - @memberjunction/computer-use-engine@6.1.0-edge.7
  - @memberjunction/predictive-studio@6.1.0-edge.7
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.7
  - @memberjunction/ai-bridge-livekit@6.1.0-edge.7
  - @memberjunction/ai-bridge-ringcentral@6.1.0-edge.7
  - @memberjunction/ai-bridge-teams@6.1.0-edge.7
  - @memberjunction/ai-bridge-twilio@6.1.0-edge.7
  - @memberjunction/ai-bridge-vonage@6.1.0-edge.7
  - @memberjunction/ai-bridge-server@6.1.0-edge.7
  - @memberjunction/remote-browser-server@6.1.0-edge.7
  - @memberjunction/ai-reranker@6.1.0-edge.7
  - @memberjunction/ai-segmentation@6.1.0-edge.7
  - @memberjunction/ai-vector-dupe@6.1.0-edge.7
  - @memberjunction/actions-apollo@6.1.0-edge.7
  - @memberjunction/actions-base@6.1.0-edge.7
  - @memberjunction/actions-bizapps-accounting@6.1.0-edge.7
  - @memberjunction/actions-bizapps-crm@6.1.0-edge.7
  - @memberjunction/actions-bizapps-formbuilders@6.1.0-edge.7
  - @memberjunction/actions-bizapps-lms@6.1.0-edge.7
  - @memberjunction/actions-bizapps-social@6.1.0-edge.7
  - @memberjunction/actions-content-autotag@6.1.0-edge.7
  - @memberjunction/core-actions@6.1.0-edge.7
  - @memberjunction/actions@6.1.0-edge.7
  - @memberjunction/action-runtime-host@6.1.0-edge.7
  - @memberjunction/archiving-engine@6.1.0-edge.7
  - @memberjunction/communication-types@6.1.0-edge.7
  - @memberjunction/entity-communications-base@6.1.0-edge.7
  - @memberjunction/communication-ms-graph@6.1.0-edge.7
  - @memberjunction/communication-sendgrid@6.1.0-edge.7
  - @memberjunction/doc-utils@6.1.0-edge.7
  - @memberjunction/encryption@6.1.0-edge.7
  - @memberjunction/external-data-sources@6.1.0-edge.7
  - @memberjunction/external-data-source-databricks@6.1.0-edge.7
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.7
  - @memberjunction/external-data-source-mysql@6.1.0-edge.7
  - @memberjunction/external-data-source-oracle@6.1.0-edge.7
  - @memberjunction/external-data-source-postgres@6.1.0-edge.7
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.7
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.7
  - @memberjunction/integration-actions@6.1.0-edge.7
  - @memberjunction/integration-engine@6.1.0-edge.7
  - @memberjunction/queue@6.1.0-edge.7
  - @memberjunction/react-linter@6.1.0-edge.7
  - @memberjunction/record-comparison@6.1.0-edge.7
  - @memberjunction/record-set-processor@6.1.0-edge.7
  - @memberjunction/scheduling-actions@6.1.0-edge.7
  - @memberjunction/scheduling-engine-base@6.1.0-edge.7
  - @memberjunction/scheduling-engine@6.1.0-edge.7
  - @memberjunction/task-graph@6.1.0-edge.7
  - @memberjunction/templates@6.1.0-edge.7
  - @memberjunction/esignature@6.1.0-edge.7
  - @memberjunction/geo-core@6.1.0-edge.7
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.7
  - @memberjunction/ai-assemblyai@6.1.0-edge.7
  - @memberjunction/ai-azure@6.1.0-edge.7
  - @memberjunction/ai-bedrock@6.1.0-edge.7
  - @memberjunction/ai-betty-bot@6.1.0-edge.7
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.7
  - @memberjunction/ai-cohere@6.1.0-edge.7
  - @memberjunction/ai-elevenlabs@6.1.0-edge.7
  - @memberjunction/ai-fireworks@6.1.0-edge.7
  - @memberjunction/ai-heygen@6.1.0-edge.7
  - @memberjunction/ai-huggingface@6.1.0-edge.7
  - @memberjunction/ai-inworld@6.1.0-edge.7
  - @memberjunction/ai-llamacpp@6.1.0-edge.7
  - @memberjunction/ai-local-embeddings@6.1.0-edge.7
  - @memberjunction/ai-minimax@6.1.0-edge.7
  - @memberjunction/ai-mistral@6.1.0-edge.7
  - @memberjunction/ai-ollama@6.1.0-edge.7
  - @memberjunction/ai-openrouter@6.1.0-edge.7
  - @memberjunction/ai-vertex@6.1.0-edge.7
  - @memberjunction/ai-zhipu@6.1.0-edge.7
  - @memberjunction/ai-xai@6.1.0-edge.7
  - @memberjunction/remote-browser-selfhost@6.1.0-edge.7
  - @memberjunction/ai-vectors-memory@6.1.0-edge.7
  - @memberjunction/ai-vectors-qdrant@6.1.0-edge.7
  - @memberjunction/ai-vectors-sqlserver@6.1.0-edge.7
  - @memberjunction/ai-vectors-pgvector@6.1.0-edge.7
  - @memberjunction/archiving-action@6.1.0-edge.7
  - @memberjunction/auth-providers@6.1.0-edge.7
  - @memberjunction/data-context-server@6.1.0-edge.7
  - @memberjunction/ai-provider-bundle@6.1.0-edge.7
  - @memberjunction/esignature-docusign@6.1.0-edge.7
  - @memberjunction/esignature-dropboxsign@6.1.0-edge.7
  - @memberjunction/esignature-pandadoc@6.1.0-edge.7
  - @memberjunction/dynamic-packages@6.1.0-edge.7

## 6.1.0-edge.6

### Minor Changes

- ac96bb6: Empty turbo's global hash, and make every in-repo `mj` invocation resolve.

  `hashOfInternalDependencies` — a hash over every non-gitignored file in the root manifest's
  workspace-dependency closure — is an input to _every_ task hash in the repo. The root
  `package.json` declared three `workspace:*` devDependencies (`cli`,
  `integration-test-suite`, `server-bootstrap-lite`) whose combined closure was 154 of 310
  packages, so editing any file in any of them invalidated all 310, builds and tests alike.
  Task-level `inputs` cannot reach this; it is upstream of them. Removing the three drops a
  one-file edit from 310/310 to 37/310 (`AI/Agents`) and 8/310 (Explorer dashboards).

  Removing them also removes the workspace-root `node_modules/.bin/mj` that a number of things
  quietly resolved through. Every consumer is repaired:
  - The 15 root scripts, plus `check:ui-layers`, `check:standards` and `test:integration`, now
    call `node packages/MJCLI/bin/run.js` directly.
  - `mj.config.cjs`'s `checkModules` used a bare specifier that only worked via the symlink the
    devDependency created. `check-module-loader.ts` _collects_ load failures rather than
    throwing, so this would have silently degraded `mj test` to "Unknown integration check
    bundle". Now an absolute `__dirname`-based path, asserted by `sibling-parity.test.ts`.
  - Seven `prebuild`/`postbuild` hooks across `ng-bootstrap`, `ng-bootstrap-lite`,
    `ng-explorer-core`, `server-bootstrap` and `server-bootstrap-lite` ran bare `mj codegen
manifest` behind `|| echo 'Warning: …'`, so a lost CLI exits 0 and the build proceeds
    against a stale class-registration manifest — a new `@RegisterClass` class never reaches it
    and tree-shaking then drops it from bundled apps. Each now calls the workspace entry point
    by path. Deliberately not a `@memberjunction/cli` devDependency: `ng-explorer-core` has six
    dependents and `ng-bootstrap` two, so a devDep there would take a CLI edit from 6/310 to
    12/310 invalidated packages, and `cli` itself depends on `server-bootstrap-lite`, where it
    would be a build-graph cycle. A path call adds no graph edge.
  - `a2aserver`, `ai-mcp-server` and `mj_codegen_api` ran bare `mj` in a fallback-less
    `prestart`, exiting 127 where no global CLI existed and silently resolving a version-skewed
    one where it did. Each now declares `@memberjunction/cli` — leaf packages only, so
    `hashOfInternalDependencies` stays `""`.
  - `pg-migrations.yml` invoked `npx mj` at four sites. With no root bin `npx` falls through to
    the npm registry, where the package named `mj` is unrelated mongodb-js tooling — in a job
    holding database credentials, in a workflow that does not trigger on `package.json`, so it
    would have stayed silent until the next release-time PG run.

  A new `check-mj-cli-resolution.mjs` gate in the `guards` job permits only the two forms that
  actually resolve, so this cannot regress silently again.

  `@memberjunction/testing-cli` carries a comment-only change to `check-module-loader.ts`
  documenting why MJ's own root config cannot use a bare specifier while an adopter's can.

  ***

  **On the level:** this is `minor` to satisfy `check:changeset`, not because anything touches
  the database. The branch adds no migration and edits no declarative metadata. The only file
  it changes under `metadata/` is `metadata/CLAUDE.md` — an instruction document, part of the
  repo-wide `npx mj` → `pnpm mj` rewrite — and the gate's trigger is `/^metadata\/.+/`, which
  matches any path under that directory including Markdown. The rule's own justification for
  metadata-⇒-minor is that "metadata counts as a migration because it becomes one" via the
  release-time `mj sync push`; a `CLAUDE.md` never becomes one. Under permanent pre mode a
  stray `minor` moves no version, so the cost is meaning rather than digits — hence this note,
  so the next reader does not take it as precedent. Narrowing that pattern to exclude
  Markdown belongs in its own PR against the gate.

### Patch Changes

- 41b0d28: Load Open App server packages in every MJ process, not only MJAPI (#4199).

  `mj sync push` (and `mj app …`, `mj test`, the MCP/A2A servers, the integration-test bootstrap)
  never imported an installed app's server package, so `Metadata.GetEntityObject` handed back a
  generic `BaseEntity` for the app's entities and every custom `Save()`, validation rule and
  lifecycle hook was silently skipped — while MJ core's own server subclasses, loaded through the
  lite manifest, did run. New `@memberjunction/dynamic-packages` extracts the loader (and the
  host-anchored import) out of `server-bootstrap` into a package with no MJ runtime dependencies,
  and each host is now one `LoadDynamicPackages({ processId })` call. ServerBootstrap consumes it
  with two deliberate behaviour changes: it no longer attempts to import the Angular forms package
  into Node, and when an `mj-app.json` sits beside its `mj.config.cjs` (an Open App repo running its
  own dev host) it now loads that app's server packages and resolver paths too.

  `dynamicPackages.server[]` stays the single list `mj app install` writes; when both it and an
  `mj-app.json` name a package, the config entry decides `Enabled` and scoping while the manifest's
  on-disk location remains the resolution fallback. Entries gain optional
  `Processes` / `ExcludeProcesses` (process IDs or prefixes: `cli`, `cli:sync`, `cli:sync:push`,
  `mjapi`, `mcp`, …) and the section gains an optional `policy` map, so a package can be scoped to
  just `mj sync` or switched off for `mj migrate`. `MJ_DYNAMIC_PACKAGES=none` and the global CLI
  flag `--no-app-packages` (declared in `--help`) disable loading for one run — for app packages AND the
  host's own generated packages; MJ core's classes still load from the manifest. The `mj` prerun hook
  publishes its process id through `MJ_DYNAMIC_PACKAGES_PROCESS` so the nested `ai-cli` /
  `testing-cli` bootstraps apply the same scoping and policy. A package already loaded in the process
  is handed back from cache without re-running its startup export. New guide:
  `guides/DYNAMIC_PACKAGE_LOADING_GUIDE.md`. `mj sync push` now warns, once per entity,
  when it is about to write with a `BaseEntity` because no subclass is registered.

- cdd25c0: Regenerate the class-registration manifests for `AuthorizationCheckServerOperation`.

  #4185 added `AuthorizationCheckServerOperation` in `@memberjunction/core-entities`, decorated `@RegisterClass(BaseRemotableOperation, 'Authorization.Check')`, without regenerating the committed class-registration manifests. Every push to `next` since has failed the Build job's manifest freshness gate. The four bootstrap manifests now import and register the class (one more registration each), which is what `pnpm run mj:manifest` produces. Without the entry, tree-shaking can drop the operation from bundled apps and the remotable `Authorization.Check` operation silently never registers.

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

- Updated dependencies [634aa8c]
- Updated dependencies [2c826f7]
- Updated dependencies [b7819d2]
- Updated dependencies [2a14c26]
- Updated dependencies [319a7ed]
- Updated dependencies [2f305df]
- Updated dependencies [197fdf8]
- Updated dependencies [62e0707]
- Updated dependencies [6673f51]
- Updated dependencies [d1d74c2]
- Updated dependencies [0312b22]
- Updated dependencies [4d33bc5]
- Updated dependencies [f6a4341]
- Updated dependencies [b8c2e33]
- Updated dependencies [d38845a]
- Updated dependencies [67e4c9e]
- Updated dependencies [0d3094c]
- Updated dependencies [0ec1980]
- Updated dependencies [41b0d28]
- Updated dependencies [fd0a019]
- Updated dependencies [43f9133]
- Updated dependencies [2cc08e1]
- Updated dependencies [ddf8621]
- Updated dependencies [2d14c62]
- Updated dependencies [b9de989]
- Updated dependencies [38d4482]
- Updated dependencies [b832d75]
- Updated dependencies [8d880cc]
- Updated dependencies [806e7f2]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [e9e9873]
- Updated dependencies [c679e8d]
- Updated dependencies [a723521]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [770cfca]
- Updated dependencies [ee85060]
- Updated dependencies [9f73528]
- Updated dependencies [d0eab88]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [98841bb]
- Updated dependencies [80fcb61]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [7f3c60c]
- Updated dependencies [512bb53]
- Updated dependencies [c11f8c6]
- Updated dependencies [1748491]
- Updated dependencies [0db6105]
- Updated dependencies [7fefca2]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
- Updated dependencies [d0eab88]
  - @memberjunction/ai-core-plus@6.1.0-edge.6
  - @memberjunction/ai-agents@6.1.0-edge.6
  - @memberjunction/core-entities@6.1.0-edge.6
  - @memberjunction/ai-cerebras@6.1.0-edge.6
  - @memberjunction/codegen-lib@6.1.0-edge.6
  - @memberjunction/core@6.1.0-edge.6
  - @memberjunction/server@6.1.0-edge.6
  - @memberjunction/actions@6.1.0-edge.6
  - @memberjunction/communication-types@6.1.0-edge.6
  - @memberjunction/communication-ms-graph@6.1.0-edge.6
  - @memberjunction/dynamic-packages@6.1.0-edge.6
  - @memberjunction/testing-integration@6.1.0-edge.6
  - @memberjunction/geo-core@6.1.0-edge.6
  - @memberjunction/auth-providers@6.1.0-edge.6
  - @memberjunction/core-actions@6.1.0-edge.6
  - @memberjunction/actions-apollo@6.1.0-edge.6
  - @memberjunction/ai-vector-dupe@6.1.0-edge.6
  - @memberjunction/archiving-engine@6.1.0-edge.6
  - @memberjunction/integration-engine@6.1.0-edge.6
  - @memberjunction/record-set-processor@6.1.0-edge.6
  - @memberjunction/content-autotagging@6.1.0-edge.6
  - @memberjunction/predictive-studio@6.1.0-edge.6
  - @memberjunction/search-engine@6.1.0-edge.6
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.6
  - @memberjunction/core-entities-server@6.1.0-edge.6
  - @memberjunction/ai-vectors-memory@6.1.0-edge.6
  - @memberjunction/ai-agent-harness@6.1.0-edge.6
  - @memberjunction/ai-agent-manager@6.1.0-edge.6
  - @memberjunction/ai-engine-base@6.1.0-edge.6
  - @memberjunction/database-designer-core@6.1.0-edge.6
  - @memberjunction/ai-form-builder@6.1.0-edge.6
  - @memberjunction/computer-use-engine@6.1.0-edge.6
  - @memberjunction/ai-prompts@6.1.0-edge.6
  - @memberjunction/ai-reranker@6.1.0-edge.6
  - @memberjunction/ai-segmentation@6.1.0-edge.6
  - @memberjunction/action-runtime-host@6.1.0-edge.6
  - @memberjunction/messaging-adapters@6.1.0-edge.6
  - @memberjunction/scheduling-engine@6.1.0-edge.6
  - @memberjunction/task-graph@6.1.0-edge.6
  - @memberjunction/templates@6.1.0-edge.6
  - @memberjunction/testing-engine@6.1.0-edge.6
  - @memberjunction/ai-anthropic@6.1.0-edge.6
  - @memberjunction/ai-assemblyai@6.1.0-edge.6
  - @memberjunction/ai-azure@6.1.0-edge.6
  - @memberjunction/ai-bedrock@6.1.0-edge.6
  - @memberjunction/ai-betty-bot@6.1.0-edge.6
  - @memberjunction/ai-cohere@6.1.0-edge.6
  - @memberjunction/ai-elevenlabs@6.1.0-edge.6
  - @memberjunction/ai-fireworks@6.1.0-edge.6
  - @memberjunction/ai-gemini@6.1.0-edge.6
  - @memberjunction/ai-groq@6.1.0-edge.6
  - @memberjunction/ai-heygen@6.1.0-edge.6
  - @memberjunction/ai-huggingface@6.1.0-edge.6
  - @memberjunction/ai-inception@6.1.0-edge.6
  - @memberjunction/ai-inworld@6.1.0-edge.6
  - @memberjunction/ai-lmstudio@6.1.0-edge.6
  - @memberjunction/ai-llamacpp@6.1.0-edge.6
  - @memberjunction/ai-local-embeddings@6.1.0-edge.6
  - @memberjunction/ai-minimax@6.1.0-edge.6
  - @memberjunction/ai-mistral@6.1.0-edge.6
  - @memberjunction/ai-ollama@6.1.0-edge.6
  - @memberjunction/ai-openai@6.1.0-edge.6
  - @memberjunction/ai-openrouter@6.1.0-edge.6
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.6
  - @memberjunction/ai-vertex@6.1.0-edge.6
  - @memberjunction/ai-zhipu@6.1.0-edge.6
  - @memberjunction/ai-xai@6.1.0-edge.6
  - @memberjunction/ai-bridge-server@6.1.0-edge.6
  - @memberjunction/remote-browser-server@6.1.0-edge.6
  - @memberjunction/queue@6.1.0-edge.6
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.6
  - @memberjunction/database-designer-actions@6.1.0-edge.6
  - @memberjunction/tag-engine-base@6.1.0-edge.6
  - @memberjunction/ai-bridge-livekit@6.1.0-edge.6
  - @memberjunction/ai-bridge-ringcentral@6.1.0-edge.6
  - @memberjunction/ai-bridge-teams@6.1.0-edge.6
  - @memberjunction/ai-bridge-twilio@6.1.0-edge.6
  - @memberjunction/ai-bridge-vonage@6.1.0-edge.6
  - @memberjunction/actions-base@6.1.0-edge.6
  - @memberjunction/actions-bizapps-accounting@6.1.0-edge.6
  - @memberjunction/actions-bizapps-crm@6.1.0-edge.6
  - @memberjunction/actions-bizapps-formbuilders@6.1.0-edge.6
  - @memberjunction/actions-bizapps-lms@6.1.0-edge.6
  - @memberjunction/actions-bizapps-social@6.1.0-edge.6
  - @memberjunction/actions-content-autotag@6.1.0-edge.6
  - @memberjunction/entity-communications-base@6.1.0-edge.6
  - @memberjunction/communication-sendgrid@6.1.0-edge.6
  - @memberjunction/doc-utils@6.1.0-edge.6
  - @memberjunction/encryption@6.1.0-edge.6
  - @memberjunction/external-data-sources@6.1.0-edge.6
  - @memberjunction/external-data-source-databricks@6.1.0-edge.6
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.6
  - @memberjunction/external-data-source-mysql@6.1.0-edge.6
  - @memberjunction/external-data-source-oracle@6.1.0-edge.6
  - @memberjunction/external-data-source-postgres@6.1.0-edge.6
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.6
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.6
  - @memberjunction/integration-actions@6.1.0-edge.6
  - @memberjunction/storage@6.1.0-edge.6
  - @memberjunction/react-linter@6.1.0-edge.6
  - @memberjunction/record-comparison@6.1.0-edge.6
  - @memberjunction/scheduling-actions@6.1.0-edge.6
  - @memberjunction/scheduling-engine-base@6.1.0-edge.6
  - @memberjunction/esignature@6.1.0-edge.6
  - @memberjunction/ai-provider-bundle@6.1.0-edge.6
  - @memberjunction/remote-browser-selfhost@6.1.0-edge.6
  - @memberjunction/ai-vectors-qdrant@6.1.0-edge.6
  - @memberjunction/ai-vectors-sqlserver@6.1.0-edge.6
  - @memberjunction/ai-vectors-pgvector@6.1.0-edge.6
  - @memberjunction/archiving-action@6.1.0-edge.6
  - @memberjunction/data-context-server@6.1.0-edge.6
  - @memberjunction/server-extensions-core@6.1.0-edge.6
  - @memberjunction/esignature-docusign@6.1.0-edge.6
  - @memberjunction/esignature-dropboxsign@6.1.0-edge.6
  - @memberjunction/esignature-pandadoc@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- d0568e6: Auto-load Open App `serverExtensions` from packages listed in host `dynamicPackages.server[]`. Packages declare them via the `MJ_SERVER_EXTENSIONS` export or `package.json` `memberjunction.serverExtensions`; `serve()` overlays host `mj.config.cjs` `serverExtensions[]` by DriverClass so operators no longer copy Open App extension blocks into the host config.
- 8b78695: Regenerate the class-registration manifests so every one of them is on the chunked format.

  The chunked manifest format (`CLASS_REGISTRATIONS_0`, `CLASS_REGISTRATIONS_1`, …) was introduced to keep
  TypeScript from hitting TS2590 on a single union that had grown too large. Only `server-bootstrap` and
  `server-bootstrap-lite` were regenerated at the time, so the remaining manifests stayed on the old
  single-array shape and the `Build` job's manifest gate has been failing on `next` ever since.

  This regenerates all of them from a fully-built workspace. Alongside the format change the sweep picks up
  registrations that had drifted out: `MJAIUsageTypeEntity` and the `LinearPriceUnitType` /
  `PerImagePriceUnitType` / `TimePerHourPriceUnitType` / `TimePerMinutePriceUnitType` pricing unit types in the
  Angular bootstraps, and `MJEntityPermissionEntityServer` / `MJTenantFilterMiddleware` / `RateLimitMiddleware`
  from `@memberjunction/server` in the server bootstrap.

  Generated output only; no hand edits, no runtime behaviour change.

  One thing worth knowing for anyone regenerating these in future: **the manifest generator is sensitive to
  build state.** `resolveSubpathExportsDetailed()` resolves a package's lazy-loading subpaths by reading the
  `.d.ts` each `exports` entry points at, and it `continue`s past any that is missing. Run `mj codegen manifest`
  against a workspace whose `dist/` folders are absent and the subpaths silently resolve to nothing — the
  package falls through to the whole-package branch and `lazy-feature-config.ts` collapses its twelve
  per-dashboard chunks into one eager import, with no warning. Build the workspace first.

- Updated dependencies [6dbe524]
- Updated dependencies [323df0f]
- Updated dependencies [b1b24d7]
- Updated dependencies [10010b2]
- Updated dependencies [405c035]
- Updated dependencies [c42c0e8]
- Updated dependencies [b9a8324]
- Updated dependencies [ff1b875]
- Updated dependencies [79483bf]
- Updated dependencies [6fd0a73]
- Updated dependencies [d735407]
- Updated dependencies [22ec804]
- Updated dependencies [8206993]
- Updated dependencies [1a2ce13]
- Updated dependencies [e63ac04]
- Updated dependencies [1940a4d]
- Updated dependencies [653c51d]
- Updated dependencies [716b930]
- Updated dependencies [fa616d3]
- Updated dependencies [1d2ffd4]
- Updated dependencies [9fe3019]
- Updated dependencies [eac9819]
- Updated dependencies [047a80f]
- Updated dependencies [887ba9c]
- Updated dependencies
- Updated dependencies [ada8784]
- Updated dependencies [d66a26a]
- Updated dependencies [b42c125]
- Updated dependencies [5f33ca8]
- Updated dependencies [79afbff]
- Updated dependencies [e3a1425]
- Updated dependencies [d0568e6]
- Updated dependencies [23c2521]
- Updated dependencies [427fa8b]
- Updated dependencies [8e469c3]
- Updated dependencies [d10f112]
- Updated dependencies [be99b35]
- Updated dependencies [f52be10]
- Updated dependencies [4f7f929]
- Updated dependencies [87aa62a]
- Updated dependencies [595c945]
- Updated dependencies [9cbe17f]
- Updated dependencies [c3557f8]
- Updated dependencies [92af88b]
- Updated dependencies [0d1f748]
- Updated dependencies [6a06c80]
- Updated dependencies [e1ebab9]
- Updated dependencies [3014248]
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
- Updated dependencies [6d4182d]
- Updated dependencies [4f20e10]
- Updated dependencies [1f66f31]
  - @memberjunction/actions-bizapps-accounting@6.1.0-edge.5
  - @memberjunction/integration-engine@6.1.0-edge.5
  - @memberjunction/core-entities@6.1.0-edge.5
  - @memberjunction/actions-apollo@6.1.0-edge.5
  - @memberjunction/core@6.1.0-edge.5
  - @memberjunction/ai-agents@6.1.0-edge.5
  - @memberjunction/actions-bizapps-social@6.1.0-edge.5
  - @memberjunction/codegen-lib@6.1.0-edge.5
  - @memberjunction/ai-core-plus@6.1.0-edge.5
  - @memberjunction/server@6.1.0-edge.5
  - @memberjunction/ai-engine-base@6.1.0-edge.5
  - @memberjunction/core-entities-server@6.1.0-edge.5
  - @memberjunction/ai-groq@6.1.0-edge.5
  - @memberjunction/ai-openai@6.1.0-edge.5
  - @memberjunction/core-actions@6.1.0-edge.5
  - @memberjunction/ai-prompts@6.1.0-edge.5
  - @memberjunction/ai-elevenlabs@6.1.0-edge.5
  - @memberjunction/messaging-adapters@6.1.0-edge.5
  - @memberjunction/server-extensions-core@6.1.0-edge.5
  - @memberjunction/storage@6.1.0-edge.5
  - @memberjunction/actions-bizapps-lms@6.1.0-edge.5
  - @memberjunction/communication-sendgrid@6.1.0-edge.5
  - @memberjunction/remote-browser-server@6.1.0-edge.5
  - @memberjunction/search-engine@6.1.0-edge.5
  - @memberjunction/integration-actions@6.1.0-edge.5
  - @memberjunction/scheduling-engine@6.1.0-edge.5
  - @memberjunction/ai-agent-harness@6.1.0-edge.5
  - @memberjunction/computer-use-engine@6.1.0-edge.5
  - @memberjunction/predictive-studio@6.1.0-edge.5
  - @memberjunction/ai-anthropic@6.1.0-edge.5
  - @memberjunction/ai-assemblyai@6.1.0-edge.5
  - @memberjunction/ai-azure@6.1.0-edge.5
  - @memberjunction/ai-bedrock@6.1.0-edge.5
  - @memberjunction/ai-betty-bot@6.1.0-edge.5
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.5
  - @memberjunction/ai-cerebras@6.1.0-edge.5
  - @memberjunction/ai-cohere@6.1.0-edge.5
  - @memberjunction/ai-fireworks@6.1.0-edge.5
  - @memberjunction/ai-gemini@6.1.0-edge.5
  - @memberjunction/ai-heygen@6.1.0-edge.5
  - @memberjunction/ai-huggingface@6.1.0-edge.5
  - @memberjunction/ai-inception@6.1.0-edge.5
  - @memberjunction/ai-inworld@6.1.0-edge.5
  - @memberjunction/ai-lmstudio@6.1.0-edge.5
  - @memberjunction/ai-llamacpp@6.1.0-edge.5
  - @memberjunction/ai-local-embeddings@6.1.0-edge.5
  - @memberjunction/ai-minimax@6.1.0-edge.5
  - @memberjunction/ai-mistral@6.1.0-edge.5
  - @memberjunction/ai-ollama@6.1.0-edge.5
  - @memberjunction/ai-openrouter@6.1.0-edge.5
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.5
  - @memberjunction/ai-vertex@6.1.0-edge.5
  - @memberjunction/ai-zhipu@6.1.0-edge.5
  - @memberjunction/ai-xai@6.1.0-edge.5
  - @memberjunction/ai-bridge-server@6.1.0-edge.5
  - @memberjunction/ai-reranker@6.1.0-edge.5
  - @memberjunction/ai-vector-dupe@6.1.0-edge.5
  - @memberjunction/actions@6.1.0-edge.5
  - @memberjunction/action-runtime-host@6.1.0-edge.5
  - @memberjunction/communication-ms-graph@6.1.0-edge.5
  - @memberjunction/content-autotagging@6.1.0-edge.5
  - @memberjunction/queue@6.1.0-edge.5
  - @memberjunction/templates@6.1.0-edge.5
  - @memberjunction/testing-engine@6.1.0-edge.5
  - @memberjunction/ai-agent-manager@6.1.0-edge.5
  - @memberjunction/ai-form-builder@6.1.0-edge.5
  - @memberjunction/ai-segmentation@6.1.0-edge.5
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.5
  - @memberjunction/record-set-processor@6.1.0-edge.5
  - @memberjunction/task-graph@6.1.0-edge.5
  - @memberjunction/database-designer-actions@6.1.0-edge.5
  - @memberjunction/database-designer-core@6.1.0-edge.5
  - @memberjunction/tag-engine-base@6.1.0-edge.5
  - @memberjunction/ai-bridge-livekit@6.1.0-edge.5
  - @memberjunction/ai-bridge-ringcentral@6.1.0-edge.5
  - @memberjunction/ai-bridge-teams@6.1.0-edge.5
  - @memberjunction/ai-bridge-twilio@6.1.0-edge.5
  - @memberjunction/ai-bridge-vonage@6.1.0-edge.5
  - @memberjunction/actions-base@6.1.0-edge.5
  - @memberjunction/actions-bizapps-crm@6.1.0-edge.5
  - @memberjunction/actions-bizapps-formbuilders@6.1.0-edge.5
  - @memberjunction/actions-content-autotag@6.1.0-edge.5
  - @memberjunction/archiving-engine@6.1.0-edge.5
  - @memberjunction/communication-types@6.1.0-edge.5
  - @memberjunction/entity-communications-base@6.1.0-edge.5
  - @memberjunction/doc-utils@6.1.0-edge.5
  - @memberjunction/encryption@6.1.0-edge.5
  - @memberjunction/external-data-sources@6.1.0-edge.5
  - @memberjunction/external-data-source-databricks@6.1.0-edge.5
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.5
  - @memberjunction/external-data-source-mysql@6.1.0-edge.5
  - @memberjunction/external-data-source-oracle@6.1.0-edge.5
  - @memberjunction/external-data-source-postgres@6.1.0-edge.5
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.5
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.5
  - @memberjunction/react-linter@6.1.0-edge.5
  - @memberjunction/record-comparison@6.1.0-edge.5
  - @memberjunction/scheduling-actions@6.1.0-edge.5
  - @memberjunction/scheduling-engine-base@6.1.0-edge.5
  - @memberjunction/testing-integration@6.1.0-edge.5
  - @memberjunction/esignature@6.1.0-edge.5
  - @memberjunction/geo-core@6.1.0-edge.5
  - @memberjunction/remote-browser-selfhost@6.1.0-edge.5
  - @memberjunction/ai-vectors-memory@6.1.0-edge.5
  - @memberjunction/ai-vectors-qdrant@6.1.0-edge.5
  - @memberjunction/ai-vectors-sqlserver@6.1.0-edge.5
  - @memberjunction/ai-vectors-pgvector@6.1.0-edge.5
  - @memberjunction/archiving-action@6.1.0-edge.5
  - @memberjunction/auth-providers@6.1.0-edge.5
  - @memberjunction/data-context-server@6.1.0-edge.5
  - @memberjunction/ai-provider-bundle@6.1.0-edge.5
  - @memberjunction/esignature-docusign@6.1.0-edge.5
  - @memberjunction/esignature-dropboxsign@6.1.0-edge.5
  - @memberjunction/esignature-pandadoc@6.1.0-edge.5

## 6.1.0-edge.4

### Minor Changes

- 00a2483: Introduces Identity Claims infrastructure in MemberJunction core for guest record claiming, account linking, and invite verification workflows (#4012).
  - Schema & Entities: Adds `IdentityClaimType` and `IdentityClaim` entities with lifecycle state transitions (`Pending`, `Claimed`, `Expired`, `Revoked`).
  - Pluggable Driver Substrate: Supports custom claim handler implementations via `BaseIdentityClaimDriver` and `@RegisterClass`.
  - Server Engine: `IdentityClaimEngineServer` handles cryptographic claim creation, SHA-256 token hashing at rest, timing-safe token verification, email notifications via MJ Communications framework with HTML escaping, configurable email providers, polymorphic entity resolution, and atomic claim redemption.

### Patch Changes

- Updated dependencies [e533ce5]
- Updated dependencies [f5e91a7]
- Updated dependencies [6242df1]
- Updated dependencies [b08d696]
- Updated dependencies [d40251e]
- Updated dependencies [a59e52d]
- Updated dependencies [e2ad3c0]
- Updated dependencies [29187f8]
- Updated dependencies [de6eb14]
- Updated dependencies [78e2667]
- Updated dependencies [a2c528f]
- Updated dependencies [1fa6f6b]
- Updated dependencies [f2fa6b3]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [516f4fb]
- Updated dependencies [e7b4833]
- Updated dependencies [9cce262]
- Updated dependencies [647bd71]
- Updated dependencies [f4fedab]
- Updated dependencies [7857d8e]
- Updated dependencies [d90a3ea]
- Updated dependencies [ebbc4e7]
- Updated dependencies [8ad04e8]
- Updated dependencies [53c341c]
- Updated dependencies [6b971ab]
- Updated dependencies [0aa2b91]
- Updated dependencies [74e161d]
- Updated dependencies [0db4f4f]
- Updated dependencies [a04d5c9]
- Updated dependencies [a09bfb5]
- Updated dependencies [bae672c]
- Updated dependencies [faac5b5]
- Updated dependencies [a1a8989]
- Updated dependencies [d31cba4]
- Updated dependencies [d078c54]
- Updated dependencies [ec71199]
- Updated dependencies [c4e98ce]
  - @memberjunction/core-entities@6.1.0-edge.4
  - @memberjunction/codegen-lib@6.1.0-edge.4
  - @memberjunction/integration-engine@6.1.0-edge.4
  - @memberjunction/server@6.1.0-edge.4
  - @memberjunction/core@6.1.0-edge.4
  - @memberjunction/geo-core@6.1.0-edge.4
  - @memberjunction/core-actions@6.1.0-edge.4
  - @memberjunction/core-entities-server@6.1.0-edge.4
  - @memberjunction/actions-bizapps-social@6.1.0-edge.4
  - @memberjunction/actions-bizapps-formbuilders@6.1.0-edge.4
  - @memberjunction/actions-apollo@6.1.0-edge.4
  - @memberjunction/content-autotagging@6.1.0-edge.4
  - @memberjunction/doc-utils@6.1.0-edge.4
  - @memberjunction/ai-betty-bot@6.1.0-edge.4
  - @memberjunction/ai-heygen@6.1.0-edge.4
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.4
  - @memberjunction/ai-agent-harness@6.1.0-edge.4
  - @memberjunction/ai-agents@6.1.0-edge.4
  - @memberjunction/ai-engine-base@6.1.0-edge.4
  - @memberjunction/ai-core-plus@6.1.0-edge.4
  - @memberjunction/computer-use-engine@6.1.0-edge.4
  - @memberjunction/predictive-studio@6.1.0-edge.4
  - @memberjunction/ai-prompts@6.1.0-edge.4
  - @memberjunction/ai-anthropic@6.1.0-edge.4
  - @memberjunction/ai-assemblyai@6.1.0-edge.4
  - @memberjunction/ai-azure@6.1.0-edge.4
  - @memberjunction/ai-bedrock@6.1.0-edge.4
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.4
  - @memberjunction/ai-cerebras@6.1.0-edge.4
  - @memberjunction/ai-cohere@6.1.0-edge.4
  - @memberjunction/ai-elevenlabs@6.1.0-edge.4
  - @memberjunction/ai-fireworks@6.1.0-edge.4
  - @memberjunction/ai-gemini@6.1.0-edge.4
  - @memberjunction/ai-groq@6.1.0-edge.4
  - @memberjunction/ai-huggingface@6.1.0-edge.4
  - @memberjunction/ai-inception@6.1.0-edge.4
  - @memberjunction/ai-inworld@6.1.0-edge.4
  - @memberjunction/ai-lmstudio@6.1.0-edge.4
  - @memberjunction/ai-llamacpp@6.1.0-edge.4
  - @memberjunction/ai-local-embeddings@6.1.0-edge.4
  - @memberjunction/ai-minimax@6.1.0-edge.4
  - @memberjunction/ai-mistral@6.1.0-edge.4
  - @memberjunction/ai-ollama@6.1.0-edge.4
  - @memberjunction/ai-openai@6.1.0-edge.4
  - @memberjunction/ai-openrouter@6.1.0-edge.4
  - @memberjunction/ai-vertex@6.1.0-edge.4
  - @memberjunction/ai-zhipu@6.1.0-edge.4
  - @memberjunction/ai-xai@6.1.0-edge.4
  - @memberjunction/ai-bridge-server@6.1.0-edge.4
  - @memberjunction/remote-browser-server@6.1.0-edge.4
  - @memberjunction/ai-reranker@6.1.0-edge.4
  - @memberjunction/ai-vector-dupe@6.1.0-edge.4
  - @memberjunction/actions@6.1.0-edge.4
  - @memberjunction/action-runtime-host@6.1.0-edge.4
  - @memberjunction/communication-ms-graph@6.1.0-edge.4
  - @memberjunction/queue@6.1.0-edge.4
  - @memberjunction/messaging-adapters@6.1.0-edge.4
  - @memberjunction/search-engine@6.1.0-edge.4
  - @memberjunction/templates@6.1.0-edge.4
  - @memberjunction/testing-engine@6.1.0-edge.4
  - @memberjunction/ai-agent-manager@6.1.0-edge.4
  - @memberjunction/ai-form-builder@6.1.0-edge.4
  - @memberjunction/ai-segmentation@6.1.0-edge.4
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.4
  - @memberjunction/record-set-processor@6.1.0-edge.4
  - @memberjunction/task-graph@6.1.0-edge.4
  - @memberjunction/database-designer-actions@6.1.0-edge.4
  - @memberjunction/database-designer-core@6.1.0-edge.4
  - @memberjunction/tag-engine-base@6.1.0-edge.4
  - @memberjunction/ai-bridge-livekit@6.1.0-edge.4
  - @memberjunction/ai-bridge-ringcentral@6.1.0-edge.4
  - @memberjunction/ai-bridge-teams@6.1.0-edge.4
  - @memberjunction/ai-bridge-twilio@6.1.0-edge.4
  - @memberjunction/ai-bridge-vonage@6.1.0-edge.4
  - @memberjunction/actions-base@6.1.0-edge.4
  - @memberjunction/actions-bizapps-accounting@6.1.0-edge.4
  - @memberjunction/actions-bizapps-crm@6.1.0-edge.4
  - @memberjunction/actions-bizapps-lms@6.1.0-edge.4
  - @memberjunction/actions-content-autotag@6.1.0-edge.4
  - @memberjunction/archiving-engine@6.1.0-edge.4
  - @memberjunction/communication-types@6.1.0-edge.4
  - @memberjunction/entity-communications-base@6.1.0-edge.4
  - @memberjunction/communication-sendgrid@6.1.0-edge.4
  - @memberjunction/encryption@6.1.0-edge.4
  - @memberjunction/external-data-sources@6.1.0-edge.4
  - @memberjunction/external-data-source-databricks@6.1.0-edge.4
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.4
  - @memberjunction/external-data-source-mysql@6.1.0-edge.4
  - @memberjunction/external-data-source-oracle@6.1.0-edge.4
  - @memberjunction/external-data-source-postgres@6.1.0-edge.4
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.4
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.4
  - @memberjunction/integration-actions@6.1.0-edge.4
  - @memberjunction/storage@6.1.0-edge.4
  - @memberjunction/react-linter@6.1.0-edge.4
  - @memberjunction/record-comparison@6.1.0-edge.4
  - @memberjunction/scheduling-actions@6.1.0-edge.4
  - @memberjunction/scheduling-engine-base@6.1.0-edge.4
  - @memberjunction/scheduling-engine@6.1.0-edge.4
  - @memberjunction/testing-integration@6.1.0-edge.4
  - @memberjunction/esignature@6.1.0-edge.4
  - @memberjunction/remote-browser-selfhost@6.1.0-edge.4
  - @memberjunction/ai-vectors-memory@6.1.0-edge.4
  - @memberjunction/ai-vectors-qdrant@6.1.0-edge.4
  - @memberjunction/ai-vectors-sqlserver@6.1.0-edge.4
  - @memberjunction/ai-vectors-pgvector@6.1.0-edge.4
  - @memberjunction/archiving-action@6.1.0-edge.4
  - @memberjunction/auth-providers@6.1.0-edge.4
  - @memberjunction/data-context-server@6.1.0-edge.4
  - @memberjunction/server-extensions-core@6.1.0-edge.4
  - @memberjunction/esignature-docusign@6.1.0-edge.4
  - @memberjunction/esignature-dropboxsign@6.1.0-edge.4
  - @memberjunction/esignature-pandadoc@6.1.0-edge.4
  - @memberjunction/ai-provider-bundle@6.1.0-edge.4

## 6.1.0-edge.3

### Patch Changes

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

- Updated dependencies [834f8d7]
- Updated dependencies [5ef97ff]
- Updated dependencies [d4a5b4c]
- Updated dependencies [2003cd3]
- Updated dependencies [f5ec13b]
- Updated dependencies [199eb2b]
- Updated dependencies [f80bdb7]
- Updated dependencies [407f2f7]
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
- Updated dependencies [8c9ed6f]
- Updated dependencies [5b30129]
- Updated dependencies [9cd81ca]
- Updated dependencies [2875f6f]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [c643ba3]
- Updated dependencies [e68d90d]
- Updated dependencies [be0bdb2]
- Updated dependencies [68b9cf0]
- Updated dependencies [d29d6b9]
- Updated dependencies [3b6be0b]
- Updated dependencies [1fdd5d0]
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [f5ec13b]
- Updated dependencies [2e2879e]
- Updated dependencies [b46330e]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [53d256f]
- Updated dependencies [6d130a5]
- Updated dependencies [af4bd79]
- Updated dependencies [f315e44]
- Updated dependencies [f5ec13b]
- Updated dependencies [7a630ba]
- Updated dependencies [2741d46]
- Updated dependencies [b6416f4]
- Updated dependencies [bc45ded]
- Updated dependencies [ca3657d]
- Updated dependencies [1bd9674]
- Updated dependencies [9f6a53b]
- Updated dependencies [6d7d3da]
- Updated dependencies [d0a2a55]
- Updated dependencies [ae2baef]
- Updated dependencies [4b1257f]
- Updated dependencies [6cd337d]
  - @memberjunction/core@6.1.0-edge.3
  - @memberjunction/core-entities@6.1.0-edge.3
  - @memberjunction/ai-agents@6.1.0-edge.3
  - @memberjunction/scheduling-engine@6.1.0-edge.3
  - @memberjunction/scheduling-engine-base@6.1.0-edge.3
  - @memberjunction/codegen-lib@6.1.0-edge.3
  - @memberjunction/content-autotagging@6.1.0-edge.3
  - @memberjunction/core-entities-server@6.1.0-edge.3
  - @memberjunction/integration-engine@6.1.0-edge.3
  - @memberjunction/server@6.1.0-edge.3
  - @memberjunction/ai-azure@6.1.0-edge.3
  - @memberjunction/ai-cerebras@6.1.0-edge.3
  - @memberjunction/ai-groq@6.1.0-edge.3
  - @memberjunction/ai-minimax@6.1.0-edge.3
  - @memberjunction/ai-mistral@6.1.0-edge.3
  - @memberjunction/ai-ollama@6.1.0-edge.3
  - @memberjunction/ai-openrouter@6.1.0-edge.3
  - @memberjunction/ai-zhipu@6.1.0-edge.3
  - @memberjunction/task-graph@6.1.0-edge.3
  - @memberjunction/ai-core-plus@6.1.0-edge.3
  - @memberjunction/ai-prompts@6.1.0-edge.3
  - @memberjunction/actions-bizapps-social@6.1.0-edge.3
  - @memberjunction/testing-engine@6.1.0-edge.3
  - @memberjunction/react-linter@6.1.0-edge.3
  - @memberjunction/storage@6.1.0-edge.3
  - @memberjunction/core-actions@6.1.0-edge.3
  - @memberjunction/auth-providers@6.1.0-edge.3
  - @memberjunction/queue@6.1.0-edge.3
  - @memberjunction/testing-integration@6.1.0-edge.3
  - @memberjunction/search-engine@6.1.0-edge.3
  - @memberjunction/ai-agent-harness@6.1.0-edge.3
  - @memberjunction/ai-agent-manager@6.1.0-edge.3
  - @memberjunction/ai-engine-base@6.1.0-edge.3
  - @memberjunction/database-designer-actions@6.1.0-edge.3
  - @memberjunction/database-designer-core@6.1.0-edge.3
  - @memberjunction/ai-form-builder@6.1.0-edge.3
  - @memberjunction/tag-engine-base@6.1.0-edge.3
  - @memberjunction/computer-use-engine@6.1.0-edge.3
  - @memberjunction/predictive-studio@6.1.0-edge.3
  - @memberjunction/ai-anthropic@6.1.0-edge.3
  - @memberjunction/ai-assemblyai@6.1.0-edge.3
  - @memberjunction/ai-bedrock@6.1.0-edge.3
  - @memberjunction/ai-betty-bot@6.1.0-edge.3
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.3
  - @memberjunction/ai-cohere@6.1.0-edge.3
  - @memberjunction/ai-elevenlabs@6.1.0-edge.3
  - @memberjunction/ai-fireworks@6.1.0-edge.3
  - @memberjunction/ai-gemini@6.1.0-edge.3
  - @memberjunction/ai-heygen@6.1.0-edge.3
  - @memberjunction/ai-huggingface@6.1.0-edge.3
  - @memberjunction/ai-inception@6.1.0-edge.3
  - @memberjunction/ai-inworld@6.1.0-edge.3
  - @memberjunction/ai-lmstudio@6.1.0-edge.3
  - @memberjunction/ai-llamacpp@6.1.0-edge.3
  - @memberjunction/ai-local-embeddings@6.1.0-edge.3
  - @memberjunction/ai-openai@6.1.0-edge.3
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.3
  - @memberjunction/ai-vertex@6.1.0-edge.3
  - @memberjunction/ai-xai@6.1.0-edge.3
  - @memberjunction/ai-bridge-livekit@6.1.0-edge.3
  - @memberjunction/ai-bridge-ringcentral@6.1.0-edge.3
  - @memberjunction/ai-bridge-teams@6.1.0-edge.3
  - @memberjunction/ai-bridge-twilio@6.1.0-edge.3
  - @memberjunction/ai-bridge-vonage@6.1.0-edge.3
  - @memberjunction/ai-bridge-server@6.1.0-edge.3
  - @memberjunction/remote-browser-selfhost@6.1.0-edge.3
  - @memberjunction/remote-browser-server@6.1.0-edge.3
  - @memberjunction/ai-reranker@6.1.0-edge.3
  - @memberjunction/ai-segmentation@6.1.0-edge.3
  - @memberjunction/ai-vector-dupe@6.1.0-edge.3
  - @memberjunction/ai-vectors-memory@6.1.0-edge.3
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.3
  - @memberjunction/ai-vectors-qdrant@6.1.0-edge.3
  - @memberjunction/ai-vectors-sqlserver@6.1.0-edge.3
  - @memberjunction/ai-vectors-pgvector@6.1.0-edge.3
  - @memberjunction/actions-apollo@6.1.0-edge.3
  - @memberjunction/actions-base@6.1.0-edge.3
  - @memberjunction/actions-bizapps-accounting@6.1.0-edge.3
  - @memberjunction/actions-bizapps-crm@6.1.0-edge.3
  - @memberjunction/actions-bizapps-formbuilders@6.1.0-edge.3
  - @memberjunction/actions-bizapps-lms@6.1.0-edge.3
  - @memberjunction/actions-content-autotag@6.1.0-edge.3
  - @memberjunction/actions@6.1.0-edge.3
  - @memberjunction/action-runtime-host@6.1.0-edge.3
  - @memberjunction/archiving-action@6.1.0-edge.3
  - @memberjunction/archiving-engine@6.1.0-edge.3
  - @memberjunction/communication-types@6.1.0-edge.3
  - @memberjunction/entity-communications-base@6.1.0-edge.3
  - @memberjunction/communication-ms-graph@6.1.0-edge.3
  - @memberjunction/communication-sendgrid@6.1.0-edge.3
  - @memberjunction/doc-utils@6.1.0-edge.3
  - @memberjunction/encryption@6.1.0-edge.3
  - @memberjunction/external-data-sources@6.1.0-edge.3
  - @memberjunction/external-data-source-databricks@6.1.0-edge.3
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.3
  - @memberjunction/external-data-source-mysql@6.1.0-edge.3
  - @memberjunction/external-data-source-oracle@6.1.0-edge.3
  - @memberjunction/external-data-source-postgres@6.1.0-edge.3
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.3
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.3
  - @memberjunction/integration-actions@6.1.0-edge.3
  - @memberjunction/data-context-server@6.1.0-edge.3
  - @memberjunction/messaging-adapters@6.1.0-edge.3
  - @memberjunction/record-comparison@6.1.0-edge.3
  - @memberjunction/record-set-processor@6.1.0-edge.3
  - @memberjunction/scheduling-actions@6.1.0-edge.3
  - @memberjunction/server-extensions-core@6.1.0-edge.3
  - @memberjunction/templates@6.1.0-edge.3
  - @memberjunction/esignature@6.1.0-edge.3
  - @memberjunction/esignature-docusign@6.1.0-edge.3
  - @memberjunction/esignature-dropboxsign@6.1.0-edge.3
  - @memberjunction/esignature-pandadoc@6.1.0-edge.3
  - @memberjunction/geo-core@6.1.0-edge.3
  - @memberjunction/ai-provider-bundle@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- 6bb2e1f: Fix Open App registration and migrations under pnpm (#3677). server-bootstrap now resolves runtime-configured packages (`dynamicPackages.server[]`, `codeGeneration.packages`) from the host application when a bare import cannot — pnpm's strict layout resolves bare specifiers from the importing package, which cannot declare runtime-known names. open-app-engine now declares the skyway packages as optionalDependencies so app migrations resolve them in every topology; a resolved provider's own load/constructor errors are no longer misreported as "provider not found".
- Updated dependencies [d430fa5]
- Updated dependencies [c49a34a]
- Updated dependencies [71817db]
- Updated dependencies [255d506]
- Updated dependencies [5ecfdb4]
- Updated dependencies [59def38]
- Updated dependencies [102a692]
- Updated dependencies [55d6299]
- Updated dependencies [11de1a3]
- Updated dependencies [8288711]
- Updated dependencies [48ff99f]
- Updated dependencies [aa4fbe9]
- Updated dependencies [9fc0e2d]
- Updated dependencies [97cbf5f]
- Updated dependencies [fccd0b2]
- Updated dependencies [9a29da4]
- Updated dependencies [0967ba7]
- Updated dependencies [de343b5]
- Updated dependencies [ac7a79a]
- Updated dependencies [2262b40]
- Updated dependencies [82a8585]
- Updated dependencies [d8adda1]
- Updated dependencies [15319b4]
- Updated dependencies [ca4feb4]
- Updated dependencies [1c0d586]
  - @memberjunction/codegen-lib@6.1.0-edge.2
  - @memberjunction/search-engine@6.1.0-edge.2
  - @memberjunction/core-entities@6.1.0-edge.2
  - @memberjunction/ai-elevenlabs@6.1.0-edge.2
  - @memberjunction/ai-assemblyai@6.1.0-edge.2
  - @memberjunction/ai-openai@6.1.0-edge.2
  - @memberjunction/ai-gemini@6.1.0-edge.2
  - @memberjunction/ai-inworld@6.1.0-edge.2
  - @memberjunction/ai-agents@6.1.0-edge.2
  - @memberjunction/actions-base@6.1.0-edge.2
  - @memberjunction/actions@6.1.0-edge.2
  - @memberjunction/core-entities-server@6.1.0-edge.2
  - @memberjunction/scheduling-engine@6.1.0-edge.2
  - @memberjunction/ai-core-plus@6.1.0-edge.2
  - @memberjunction/task-graph@6.1.0-edge.2
  - @memberjunction/server@6.1.0-edge.2
  - @memberjunction/ai-groq@6.1.0-edge.2
  - @memberjunction/core@6.1.0-edge.2
  - @memberjunction/testing-integration@6.1.0-edge.2
  - @memberjunction/ai-engine-base@6.1.0-edge.2
  - @memberjunction/ai-xai@6.1.0-edge.2
  - @memberjunction/ai-huggingface@6.1.0-edge.2
  - @memberjunction/ai-agent-manager@6.1.0-edge.2
  - @memberjunction/integration-engine@6.1.0-edge.2
  - @memberjunction/storage@6.1.0-edge.2
  - @memberjunction/core-actions@6.1.0-edge.2
  - @memberjunction/ai-vector-dupe@6.1.0-edge.2
  - @memberjunction/messaging-adapters@6.1.0-edge.2
  - @memberjunction/ai-agent-harness@6.1.0-edge.2
  - @memberjunction/database-designer-actions@6.1.0-edge.2
  - @memberjunction/database-designer-core@6.1.0-edge.2
  - @memberjunction/ai-form-builder@6.1.0-edge.2
  - @memberjunction/tag-engine-base@6.1.0-edge.2
  - @memberjunction/computer-use-engine@6.1.0-edge.2
  - @memberjunction/predictive-studio@6.1.0-edge.2
  - @memberjunction/ai-prompts@6.1.0-edge.2
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.2
  - @memberjunction/ai-bridge-livekit@6.1.0-edge.2
  - @memberjunction/ai-bridge-ringcentral@6.1.0-edge.2
  - @memberjunction/ai-bridge-teams@6.1.0-edge.2
  - @memberjunction/ai-bridge-twilio@6.1.0-edge.2
  - @memberjunction/ai-bridge-vonage@6.1.0-edge.2
  - @memberjunction/ai-bridge-server@6.1.0-edge.2
  - @memberjunction/remote-browser-server@6.1.0-edge.2
  - @memberjunction/ai-reranker@6.1.0-edge.2
  - @memberjunction/ai-segmentation@6.1.0-edge.2
  - @memberjunction/actions-apollo@6.1.0-edge.2
  - @memberjunction/actions-bizapps-accounting@6.1.0-edge.2
  - @memberjunction/actions-bizapps-crm@6.1.0-edge.2
  - @memberjunction/actions-bizapps-formbuilders@6.1.0-edge.2
  - @memberjunction/actions-bizapps-lms@6.1.0-edge.2
  - @memberjunction/actions-bizapps-social@6.1.0-edge.2
  - @memberjunction/actions-content-autotag@6.1.0-edge.2
  - @memberjunction/action-runtime-host@6.1.0-edge.2
  - @memberjunction/archiving-engine@6.1.0-edge.2
  - @memberjunction/communication-types@6.1.0-edge.2
  - @memberjunction/entity-communications-base@6.1.0-edge.2
  - @memberjunction/communication-ms-graph@6.1.0-edge.2
  - @memberjunction/communication-sendgrid@6.1.0-edge.2
  - @memberjunction/content-autotagging@6.1.0-edge.2
  - @memberjunction/doc-utils@6.1.0-edge.2
  - @memberjunction/encryption@6.1.0-edge.2
  - @memberjunction/external-data-sources@6.1.0-edge.2
  - @memberjunction/external-data-source-databricks@6.1.0-edge.2
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.2
  - @memberjunction/external-data-source-mysql@6.1.0-edge.2
  - @memberjunction/external-data-source-oracle@6.1.0-edge.2
  - @memberjunction/external-data-source-postgres@6.1.0-edge.2
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.2
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.2
  - @memberjunction/integration-actions@6.1.0-edge.2
  - @memberjunction/queue@6.1.0-edge.2
  - @memberjunction/react-linter@6.1.0-edge.2
  - @memberjunction/record-comparison@6.1.0-edge.2
  - @memberjunction/record-set-processor@6.1.0-edge.2
  - @memberjunction/scheduling-actions@6.1.0-edge.2
  - @memberjunction/scheduling-engine-base@6.1.0-edge.2
  - @memberjunction/templates@6.1.0-edge.2
  - @memberjunction/testing-engine@6.1.0-edge.2
  - @memberjunction/esignature@6.1.0-edge.2
  - @memberjunction/geo-core@6.1.0-edge.2
  - @memberjunction/ai-anthropic@6.1.0-edge.2
  - @memberjunction/ai-azure@6.1.0-edge.2
  - @memberjunction/ai-bedrock@6.1.0-edge.2
  - @memberjunction/ai-betty-bot@6.1.0-edge.2
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.2
  - @memberjunction/ai-cerebras@6.1.0-edge.2
  - @memberjunction/ai-cohere@6.1.0-edge.2
  - @memberjunction/ai-fireworks@6.1.0-edge.2
  - @memberjunction/ai-heygen@6.1.0-edge.2
  - @memberjunction/ai-inception@6.1.0-edge.2
  - @memberjunction/ai-lmstudio@6.1.0-edge.2
  - @memberjunction/ai-llamacpp@6.1.0-edge.2
  - @memberjunction/ai-local-embeddings@6.1.0-edge.2
  - @memberjunction/ai-minimax@6.1.0-edge.2
  - @memberjunction/ai-mistral@6.1.0-edge.2
  - @memberjunction/ai-ollama@6.1.0-edge.2
  - @memberjunction/ai-openrouter@6.1.0-edge.2
  - @memberjunction/ai-vertex@6.1.0-edge.2
  - @memberjunction/ai-zhipu@6.1.0-edge.2
  - @memberjunction/ai-provider-bundle@6.1.0-edge.2
  - @memberjunction/archiving-action@6.1.0-edge.2
  - @memberjunction/remote-browser-selfhost@6.1.0-edge.2
  - @memberjunction/ai-vectors-memory@6.1.0-edge.2
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.2
  - @memberjunction/ai-vectors-qdrant@6.1.0-edge.2
  - @memberjunction/ai-vectors-sqlserver@6.1.0-edge.2
  - @memberjunction/ai-vectors-pgvector@6.1.0-edge.2
  - @memberjunction/auth-providers@6.1.0-edge.2
  - @memberjunction/data-context-server@6.1.0-edge.2
  - @memberjunction/server-extensions-core@6.1.0-edge.2
  - @memberjunction/esignature-docusign@6.1.0-edge.2
  - @memberjunction/esignature-dropboxsign@6.1.0-edge.2
  - @memberjunction/esignature-pandadoc@6.1.0-edge.2

## 6.1.0-edge.1

### Minor Changes

- 394d276: Phase 0 of the unified workflow DAG engine program (plan: PR #3456) — retires three dead or superseded subsystems so the **Workflow** name is freed for the program's user-facing vocabulary, and so the task-graph engine isn't built alongside a parallel, non-functioning orchestration model.

  **Eleven tables dropped** — the Skip v1-era workflow schema (`Workflow`, `WorkflowRun`, `WorkflowEngine`), the Skip v1-era report artifact (`Report`, `ReportCategory`, `ReportSnapshot`, `ReportUserState`, `ReportVersion`), the legacy `ScheduledAction` / `ScheduledActionParam` pair, and the report-era `OutputTriggerType`. All were verified dead or superseded: nothing outside generated code read the workflow tables, the `Reports` resource type named a `DriverClass` (`ReportResource`) that exists nowhere in the repo, and the legacy scheduled-action cron due-check is mathematically always-false so authored schedules could never fire.

  **Breaking — the report execution surface is gone.** `RunReport` was already marked `@deprecated` ("Reports are no longer supported... Interactive Components and Artifacts are replacements") and read `vwReports`, which this migration drops. Removed: `IRunReportProvider`, the `RunReport` class, `RunReportParams` / `RunReportResult`, `BaseEntity.RunReportProviderToUse`, `BaseAngularComponent.RunReportToUse`, `GraphQLDataProvider.GetReportData`, the `GetReportData` GraphQL query and `CreateReportFromConversationDetailID` mutation, and the `GET /reports/:reportId` REST endpoint. Accepted deliberately in the open v6 breaking-change window. Consumers should use Interactive Components and Artifacts.

  **Scheduled Actions are superseded by Scheduled Jobs, and the UI moved with them.** Contrary to the original plan's read, the entities were live authoring surface: four Knowledge Hub / AI dashboards created and read them. Those surfaces now author a `MJ: Scheduled Jobs` row of type **Action** — the same work, executed by `ActionScheduledJobDriver`, with the action and its parameters carried in the job's `Configuration` JSON rather than in child parameter rows. `ContentSource.ScheduledActionID` becomes `ContentSource.ScheduledJobID`. A shared `action-scheduled-job` helper in `ng-dashboards` owns the mapping so it isn't triplicated across surfaces.

  **Also removed:** the `@memberjunction/scheduled-actions` and `@memberjunction/scheduled-actions-server` packages (nothing depended on either), the `MJScheduledActionEntityExtended` subclass, the "coming soon" Scheduled Actions placeholder dashboard, and the Explorer report wiring (route, `TabService.OpenReport`, `NavigationService.OpenReport`, resource-type map entry, home-pin matcher, and the dashboard add-item Reports branch).

### Patch Changes

- 394d276: Register the external agent harness adapters in the server bootstraps

  Without this, an agent of type `Harness` **silently runs as an ordinary prompt agent** in MJAPI.

  `@memberjunction/ai-agent-harness` was not a dependency of either server bootstrap, so its
  `@RegisterClass` decorators never executed in the server process. `AgentRunner` resolves the agent
  type's `DriverClass` against the `BaseAgent` registry and falls back to plain `BaseAgent` when it
  finds nothing — which does not error. The agent runs, reports success, and has no harness, no
  sandbox and no credentials.

  Adds the dependency to both bootstraps and regenerates the manifests, so `HarnessAgentType`,
  `HarnessAgentBase` and all six adapters are registered where the server actually runs.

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
  - @memberjunction/external-data-source-databricks@6.1.0-edge.1
  - @memberjunction/ai-agent-harness@6.1.0-edge.1
  - @memberjunction/core-entities@6.1.0-edge.1
  - @memberjunction/ai-agents@6.1.0-edge.1
  - @memberjunction/ai-mistral@6.1.0-edge.1
  - @memberjunction/server@6.1.0-edge.1
  - @memberjunction/ai-core-plus@6.1.0-edge.1
  - @memberjunction/task-graph@6.1.0-edge.1
  - @memberjunction/messaging-adapters@6.1.0-edge.1
  - @memberjunction/scheduling-engine@6.1.0-edge.1
  - @memberjunction/scheduling-actions@6.1.0-edge.1
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.1
  - @memberjunction/content-autotagging@6.1.0-edge.1
  - @memberjunction/actions-content-autotag@6.1.0-edge.1
  - @memberjunction/ai-agent-manager@6.1.0-edge.1
  - @memberjunction/database-designer-actions@6.1.0-edge.1
  - @memberjunction/ai-form-builder@6.1.0-edge.1
  - @memberjunction/computer-use-engine@6.1.0-edge.1
  - @memberjunction/predictive-studio@6.1.0-edge.1
  - @memberjunction/actions-apollo@6.1.0-edge.1
  - @memberjunction/actions-bizapps-accounting@6.1.0-edge.1
  - @memberjunction/actions-bizapps-crm@6.1.0-edge.1
  - @memberjunction/actions-bizapps-formbuilders@6.1.0-edge.1
  - @memberjunction/actions-bizapps-lms@6.1.0-edge.1
  - @memberjunction/actions-bizapps-social@6.1.0-edge.1
  - @memberjunction/core-actions@6.1.0-edge.1
  - @memberjunction/action-runtime-host@6.1.0-edge.1
  - @memberjunction/archiving-action@6.1.0-edge.1
  - @memberjunction/codegen-lib@6.1.0-edge.1
  - @memberjunction/integration-actions@6.1.0-edge.1
  - @memberjunction/record-set-processor@6.1.0-edge.1
  - @memberjunction/archiving-engine@6.1.0-edge.1
  - @memberjunction/search-engine@6.1.0-edge.1
  - @memberjunction/esignature@6.1.0-edge.1
  - @memberjunction/ai-engine-base@6.1.0-edge.1
  - @memberjunction/database-designer-core@6.1.0-edge.1
  - @memberjunction/tag-engine-base@6.1.0-edge.1
  - @memberjunction/ai-prompts@6.1.0-edge.1
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.1
  - @memberjunction/ai-bridge-livekit@6.1.0-edge.1
  - @memberjunction/ai-bridge-ringcentral@6.1.0-edge.1
  - @memberjunction/ai-bridge-teams@6.1.0-edge.1
  - @memberjunction/ai-bridge-twilio@6.1.0-edge.1
  - @memberjunction/ai-bridge-vonage@6.1.0-edge.1
  - @memberjunction/ai-bridge-server@6.1.0-edge.1
  - @memberjunction/remote-browser-selfhost@6.1.0-edge.1
  - @memberjunction/remote-browser-server@6.1.0-edge.1
  - @memberjunction/ai-reranker@6.1.0-edge.1
  - @memberjunction/ai-segmentation@6.1.0-edge.1
  - @memberjunction/ai-vector-dupe@6.1.0-edge.1
  - @memberjunction/ai-vectors-memory@6.1.0-edge.1
  - @memberjunction/ai-vectors-qdrant@6.1.0-edge.1
  - @memberjunction/ai-vectors-sqlserver@6.1.0-edge.1
  - @memberjunction/ai-vectors-pgvector@6.1.0-edge.1
  - @memberjunction/actions-base@6.1.0-edge.1
  - @memberjunction/auth-providers@6.1.0-edge.1
  - @memberjunction/communication-types@6.1.0-edge.1
  - @memberjunction/entity-communications-base@6.1.0-edge.1
  - @memberjunction/communication-ms-graph@6.1.0-edge.1
  - @memberjunction/communication-sendgrid@6.1.0-edge.1
  - @memberjunction/doc-utils@6.1.0-edge.1
  - @memberjunction/encryption@6.1.0-edge.1
  - @memberjunction/external-data-sources@6.1.0-edge.1
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.1
  - @memberjunction/external-data-source-mysql@6.1.0-edge.1
  - @memberjunction/external-data-source-oracle@6.1.0-edge.1
  - @memberjunction/external-data-source-postgres@6.1.0-edge.1
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.1
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.1
  - @memberjunction/integration-engine@6.1.0-edge.1
  - @memberjunction/core-entities-server@6.1.0-edge.1
  - @memberjunction/data-context-server@6.1.0-edge.1
  - @memberjunction/queue@6.1.0-edge.1
  - @memberjunction/react-linter@6.1.0-edge.1
  - @memberjunction/record-comparison@6.1.0-edge.1
  - @memberjunction/scheduling-engine-base@6.1.0-edge.1
  - @memberjunction/server-extensions-core@6.1.0-edge.1
  - @memberjunction/templates@6.1.0-edge.1
  - @memberjunction/testing-engine@6.1.0-edge.1
  - @memberjunction/testing-integration@6.1.0-edge.1
  - @memberjunction/geo-core@6.1.0-edge.1
  - @memberjunction/ai-provider-bundle@6.1.0-edge.1
  - @memberjunction/esignature-docusign@6.1.0-edge.1
  - @memberjunction/esignature-dropboxsign@6.1.0-edge.1
  - @memberjunction/esignature-pandadoc@6.1.0-edge.1
  - @memberjunction/ai-anthropic@6.1.0-edge.1
  - @memberjunction/ai-assemblyai@6.1.0-edge.1
  - @memberjunction/ai-azure@6.1.0-edge.1
  - @memberjunction/ai-bedrock@6.1.0-edge.1
  - @memberjunction/ai-betty-bot@6.1.0-edge.1
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.1
  - @memberjunction/ai-cerebras@6.1.0-edge.1
  - @memberjunction/ai-cohere@6.1.0-edge.1
  - @memberjunction/ai-elevenlabs@6.1.0-edge.1
  - @memberjunction/ai-fireworks@6.1.0-edge.1
  - @memberjunction/ai-gemini@6.1.0-edge.1
  - @memberjunction/ai-groq@6.1.0-edge.1
  - @memberjunction/ai-heygen@6.1.0-edge.1
  - @memberjunction/ai-huggingface@6.1.0-edge.1
  - @memberjunction/ai-inception@6.1.0-edge.1
  - @memberjunction/ai-inworld@6.1.0-edge.1
  - @memberjunction/ai-lmstudio@6.1.0-edge.1
  - @memberjunction/ai-llamacpp@6.1.0-edge.1
  - @memberjunction/ai-local-embeddings@6.1.0-edge.1
  - @memberjunction/ai-minimax@6.1.0-edge.1
  - @memberjunction/ai-ollama@6.1.0-edge.1
  - @memberjunction/ai-openai@6.1.0-edge.1
  - @memberjunction/ai-openrouter@6.1.0-edge.1
  - @memberjunction/ai-vertex@6.1.0-edge.1
  - @memberjunction/ai-zhipu@6.1.0-edge.1
  - @memberjunction/ai-xai@6.1.0-edge.1

## 6.1.0-edge.0

### Minor Changes

- a16f0db: <!-- Bump type is `minor`, not `major`, even though this IS a breaking change. The repo sits
       at an unpublished 6.0.0 (nothing above 5.51.0 is on npm) and 6.0.0 is itself the era open
       that carries the 6.x breaking changes — so this ships *inside* it. Under the fixed group
       and changesets pre-mode, a `major` here resolves to 7.0.0-edge.0 and burns the entire 6.x
       era in one release; verified by running `changeset version`. publish.yml's era gate only
       hard-fails *unsuffixed* versions, so `7.0.0-edge.0` would sail through it. Use `major`
       only once 6.x has actually shipped and you mean to open 7. -->

  **BREAKING (6.x): remove the 36 vendor connectors from `@memberjunction/integration-connectors`.**

  Every one of them was a duplicate — the same class shipped from both this monorepo and the
  [MemberJunction/Integrations](https://github.com/MemberJunction/Integrations) repo, where each connector
  is a self-contained Open App (`@memberjunction/connector-<vendor>`) with its own versioning, changesets,
  metadata, CI gates and seed migrations for SQL Server **and** PostgreSQL. The Integrations copy is the
  one that ships to customers; keeping a second copy here meant fixing everything twice and letting the
  two drift. The Integrations repo is now the single source of truth, and connectors version independently
  of the MJ core release train.

  Removed: Aptify, Blackbaud, ConstantContact, Cvent, DynamicsDataverse, FileFeed, Fonteva, GrowthZone,
  Hivebrite, HubSpot, iMIS, MJToMJ, MagnetMail, Mailchimp, MemberSuite, NeonCRM, NetForum, NetSuite,
  NimbleAMS, Novi, ORCID, OpenWater, PathLMS, PheedLoop, PropFuel, QuickBooks, Rasa, Reach360,
  RelationalDB, Rhythm, SageIntacct, Salesforce, SharePoint, Wicket, WildApricot, YourMembership — plus
  their unit tests, fixtures and the `generate-integration-actions.ts` CLI that existed only to instantiate
  them.

  **What remains** is the three External Data Source connector base classes —
  `BaseExternalDataSourceConnector`, `BaseSqlExternalDataSourceConnector` and
  `BaseDocumentDataSourceConnector`. These are _not_ duplicated: six shipped Open Apps (SQL Server,
  PostgreSQL, MySQL, Oracle, Snowflake, MongoDB) import them from this package rather than carrying their
  own copy, so the package stays — reduced to that shared layer.

  **Migration.** Install the Open App for each connector you use. Its seed migration writes the _same_
  `__mj.Integration` row (same hardcoded ID as the original monorepo seed) with `ClassName` and
  `ImportPath` re-pointed to the connector's npm package, so existing `CompanyIntegration` records keep
  working. Direct imports change from `@memberjunction/integration-connectors` to
  `@memberjunction/connector-<vendor>`. **A deployment that upgrades to 6.x without installing the
  corresponding Open App will have catalog rows pointing at a package that no longer contains those
  classes, and those integrations will fail to resolve.** Applied migrations under `migrations/v5/**` are
  untouched — the re-point happens forward, through each Open App's own migration.

  **The same-ID re-point holds for 16 of the 24 monorepo-seeded integrations, but NOT for seven of them.**
  Comparing every `spCreateIntegration` seed in `migrations/v5/**` against every Open App seed in the
  Integrations repo, these seven do not re-point an existing row and need a manual step before or during a
  6.x upgrade:

  | Integration      | monorepo seed                   | Open App seed                   | what happens on install                                  |
  | ---------------- | ------------------------------- | ------------------------------- | -------------------------------------------------------- |
  | Mailchimp        | `987FA1B5-…` `Mailchimp`        | `D9C7F5B4-…` `mailchimp`        | **install fails** — `UQ_Integration_Name` violation      |
  | Blackbaud        | `2BBF275A-…` `Blackbaud`        | `0159550E-…` `blackbaud`        | **install fails** — same, collation is `CI`              |
  | HubSpot          | `3DD4C246-…` `HubSpot`          | `71EC4CCB-…` `HubSpot`          | **install fails** — same                                 |
  | MagnetMail       | `7F9BD70C-…` `MagnetMail`       | `98A49146-…` `magnetmail`       | **install fails** — same                                 |
  | Wild Apricot     | `4FB2B6BF-…` `Wild Apricot`     | `FE1334F6-…` `Wild Apricot`     | **install fails** — same                                 |
  | Constant Contact | `16B66076-…` `Constant Contact` | `65BB124A-…` `constant-contact` | installs a **second** row; the original silently dangles |
  | File Feed        | `D26F22CE-…` `File Feed`        | _(no seed migration at all)_    | nothing re-points it; the row dangles                    |

  For the five collision cases the Open App migration aborts on `UQ_Integration_Name`, so the connector
  cannot be installed at all until the pre-existing row is renamed or removed; for the last two the install
  succeeds but leaves the original row pointing at the emptied package. Repointing those seven rows —
  either by aligning the Open App seed IDs or by a forward re-point migration — is a prerequisite for the
  6.x cut, not an upgrade footnote.

  Also in this change:
  - `@memberjunction/server-bootstrap` drops its `@memberjunction/integration-connectors` dependency and
    the 35 corresponding entries from its generated class-registration manifest. That dependency existed
    solely to statically pin `@RegisterClass` classes against tree-shaking; the remaining base classes are
    abstract and register nothing, so it no longer served a purpose.
  - `@memberjunction/integration-connectors` drops `jsonwebtoken`, `mssql`, `zod` and
    `@memberjunction/global`, none of which the remaining source imports.
  - `packages/Integration/docs/connector-development.md` and `INTEGRATION_ACTIONS.md` now direct new
    connector work to the Integrations repo, with a table mapping each monorepo convention to its Open App
    equivalent (including the registration-key change from the bare class symbol to the npm package name).

### Patch Changes

- Updated dependencies [cd520e2]
- Updated dependencies [24b22c9]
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
- Updated dependencies [19ca0b4]
- Updated dependencies [e76b195]
  - @memberjunction/codegen-lib@6.1.0-edge.0
  - @memberjunction/ai-elevenlabs@6.1.0-edge.0
  - @memberjunction/core-entities@6.1.0-edge.0
  - @memberjunction/actions@6.1.0-edge.0
  - @memberjunction/actions-base@6.1.0-edge.0
  - @memberjunction/core@6.1.0-edge.0
  - @memberjunction/server@6.1.0-edge.0
  - @memberjunction/search-engine@6.1.0-edge.0
  - @memberjunction/core-actions@6.1.0-edge.0
  - @memberjunction/messaging-adapters@6.1.0-edge.0
  - @memberjunction/react-linter@6.1.0-edge.0
  - @memberjunction/server-extensions-core@6.1.0-edge.0
  - @memberjunction/testing-integration@6.1.0-edge.0
  - @memberjunction/ai-provider-bundle@6.1.0-edge.0
  - @memberjunction/ai-agent-manager@6.1.0-edge.0
  - @memberjunction/ai-agents@6.1.0-edge.0
  - @memberjunction/ai-engine-base@6.1.0-edge.0
  - @memberjunction/ai-core-plus@6.1.0-edge.0
  - @memberjunction/database-designer-actions@6.1.0-edge.0
  - @memberjunction/database-designer-core@6.1.0-edge.0
  - @memberjunction/ai-form-builder@6.1.0-edge.0
  - @memberjunction/tag-engine-base@6.1.0-edge.0
  - @memberjunction/computer-use-engine@6.1.0-edge.0
  - @memberjunction/predictive-studio@6.1.0-edge.0
  - @memberjunction/ai-prompts@6.1.0-edge.0
  - @memberjunction/ai-recommendations-rex@6.1.0-edge.0
  - @memberjunction/ai-bridge-livekit@6.1.0-edge.0
  - @memberjunction/ai-bridge-ringcentral@6.1.0-edge.0
  - @memberjunction/ai-bridge-teams@6.1.0-edge.0
  - @memberjunction/ai-bridge-twilio@6.1.0-edge.0
  - @memberjunction/ai-bridge-vonage@6.1.0-edge.0
  - @memberjunction/ai-bridge-server@6.1.0-edge.0
  - @memberjunction/remote-browser-server@6.1.0-edge.0
  - @memberjunction/ai-reranker@6.1.0-edge.0
  - @memberjunction/ai-segmentation@6.1.0-edge.0
  - @memberjunction/ai-vector-dupe@6.1.0-edge.0
  - @memberjunction/actions-apollo@6.1.0-edge.0
  - @memberjunction/actions-bizapps-accounting@6.1.0-edge.0
  - @memberjunction/actions-bizapps-crm@6.1.0-edge.0
  - @memberjunction/actions-bizapps-formbuilders@6.1.0-edge.0
  - @memberjunction/actions-bizapps-lms@6.1.0-edge.0
  - @memberjunction/actions-bizapps-social@6.1.0-edge.0
  - @memberjunction/actions-content-autotag@6.1.0-edge.0
  - @memberjunction/action-runtime-host@6.1.0-edge.0
  - @memberjunction/archiving-engine@6.1.0-edge.0
  - @memberjunction/communication-types@6.1.0-edge.0
  - @memberjunction/entity-communications-base@6.1.0-edge.0
  - @memberjunction/communication-ms-graph@6.1.0-edge.0
  - @memberjunction/communication-sendgrid@6.1.0-edge.0
  - @memberjunction/content-autotagging@6.1.0-edge.0
  - @memberjunction/doc-utils@6.1.0-edge.0
  - @memberjunction/encryption@6.1.0-edge.0
  - @memberjunction/external-data-sources@6.1.0-edge.0
  - @memberjunction/external-data-source-mongodb@6.1.0-edge.0
  - @memberjunction/external-data-source-mysql@6.1.0-edge.0
  - @memberjunction/external-data-source-oracle@6.1.0-edge.0
  - @memberjunction/external-data-source-postgres@6.1.0-edge.0
  - @memberjunction/external-data-source-sqlserver@6.1.0-edge.0
  - @memberjunction/external-data-source-snowflake@6.1.0-edge.0
  - @memberjunction/integration-actions@6.1.0-edge.0
  - @memberjunction/integration-engine@6.1.0-edge.0
  - @memberjunction/core-entities-server@6.1.0-edge.0
  - @memberjunction/queue@6.1.0-edge.0
  - @memberjunction/storage@6.1.0-edge.0
  - @memberjunction/record-comparison@6.1.0-edge.0
  - @memberjunction/record-set-processor@6.1.0-edge.0
  - @memberjunction/scheduling-actions@6.1.0-edge.0
  - @memberjunction/scheduling-engine-base@6.1.0-edge.0
  - @memberjunction/scheduling-engine@6.1.0-edge.0
  - @memberjunction/templates@6.1.0-edge.0
  - @memberjunction/testing-engine@6.1.0-edge.0
  - @memberjunction/esignature@6.1.0-edge.0
  - @memberjunction/geo-core@6.1.0-edge.0
  - @memberjunction/archiving-action@6.1.0-edge.0
  - @memberjunction/remote-browser-selfhost@6.1.0-edge.0
  - @memberjunction/ai-vectors-memory@6.1.0-edge.0
  - @memberjunction/ai-vectors-pinecone@6.1.0-edge.0
  - @memberjunction/ai-vectors-qdrant@6.1.0-edge.0
  - @memberjunction/ai-vectors-sqlserver@6.1.0-edge.0
  - @memberjunction/ai-vectors-pgvector@6.1.0-edge.0
  - @memberjunction/auth-providers@6.1.0-edge.0
  - @memberjunction/data-context-server@6.1.0-edge.0
  - @memberjunction/esignature-docusign@6.1.0-edge.0
  - @memberjunction/esignature-dropboxsign@6.1.0-edge.0
  - @memberjunction/esignature-pandadoc@6.1.0-edge.0
  - @memberjunction/ai-anthropic@6.1.0-edge.0
  - @memberjunction/ai-assemblyai@6.1.0-edge.0
  - @memberjunction/ai-azure@6.1.0-edge.0
  - @memberjunction/ai-bedrock@6.1.0-edge.0
  - @memberjunction/ai-betty-bot@6.1.0-edge.0
  - @memberjunction/ai-blackforestlabs@6.1.0-edge.0
  - @memberjunction/ai-cerebras@6.1.0-edge.0
  - @memberjunction/ai-cohere@6.1.0-edge.0
  - @memberjunction/ai-fireworks@6.1.0-edge.0
  - @memberjunction/ai-gemini@6.1.0-edge.0
  - @memberjunction/ai-groq@6.1.0-edge.0
  - @memberjunction/ai-heygen@6.1.0-edge.0
  - @memberjunction/ai-huggingface@6.1.0-edge.0
  - @memberjunction/ai-inception@6.1.0-edge.0
  - @memberjunction/ai-inworld@6.1.0-edge.0
  - @memberjunction/ai-lmstudio@6.1.0-edge.0
  - @memberjunction/ai-llamacpp@6.1.0-edge.0
  - @memberjunction/ai-local-embeddings@6.1.0-edge.0
  - @memberjunction/ai-minimax@6.1.0-edge.0
  - @memberjunction/ai-mistral@6.1.0-edge.0
  - @memberjunction/ai-ollama@6.1.0-edge.0
  - @memberjunction/ai-openai@6.1.0-edge.0
  - @memberjunction/ai-openrouter@6.1.0-edge.0
  - @memberjunction/ai-vertex@6.1.0-edge.0
  - @memberjunction/ai-zhipu@6.1.0-edge.0
  - @memberjunction/ai-xai@6.1.0-edge.0

## 6.0.0

### Patch Changes

- Updated dependencies [a2670a9]
  - @memberjunction/core@6.0.0
  - @memberjunction/ai-agent-manager@6.0.0
  - @memberjunction/ai-agents@6.0.0
  - @memberjunction/ai-engine-base@6.0.0
  - @memberjunction/ai-core-plus@6.0.0
  - @memberjunction/database-designer-actions@6.0.0
  - @memberjunction/database-designer-core@6.0.0
  - @memberjunction/ai-form-builder@6.0.0
  - @memberjunction/tag-engine-base@6.0.0
  - @memberjunction/computer-use-engine@6.0.0
  - @memberjunction/predictive-studio@6.0.0
  - @memberjunction/ai-prompts@6.0.0
  - @memberjunction/ai-recommendations-rex@6.0.0
  - @memberjunction/ai-bridge-livekit@6.0.0
  - @memberjunction/ai-bridge-ringcentral@6.0.0
  - @memberjunction/ai-bridge-teams@6.0.0
  - @memberjunction/ai-bridge-twilio@6.0.0
  - @memberjunction/ai-bridge-vonage@6.0.0
  - @memberjunction/ai-bridge-server@6.0.0
  - @memberjunction/remote-browser-selfhost@6.0.0
  - @memberjunction/remote-browser-server@6.0.0
  - @memberjunction/ai-reranker@6.0.0
  - @memberjunction/ai-segmentation@6.0.0
  - @memberjunction/ai-vector-dupe@6.0.0
  - @memberjunction/ai-vectors-memory@6.0.0
  - @memberjunction/ai-vectors-pinecone@6.0.0
  - @memberjunction/ai-vectors-qdrant@6.0.0
  - @memberjunction/ai-vectors-sqlserver@6.0.0
  - @memberjunction/ai-vectors-pgvector@6.0.0
  - @memberjunction/actions-apollo@6.0.0
  - @memberjunction/actions-base@6.0.0
  - @memberjunction/actions-bizapps-accounting@6.0.0
  - @memberjunction/actions-bizapps-crm@6.0.0
  - @memberjunction/actions-bizapps-formbuilders@6.0.0
  - @memberjunction/actions-bizapps-lms@6.0.0
  - @memberjunction/actions-bizapps-social@6.0.0
  - @memberjunction/actions-content-autotag@6.0.0
  - @memberjunction/core-actions@6.0.0
  - @memberjunction/actions@6.0.0
  - @memberjunction/action-runtime-host@6.0.0
  - @memberjunction/archiving-action@6.0.0
  - @memberjunction/archiving-engine@6.0.0
  - @memberjunction/auth-providers@6.0.0
  - @memberjunction/codegen-lib@6.0.0
  - @memberjunction/communication-types@6.0.0
  - @memberjunction/entity-communications-base@6.0.0
  - @memberjunction/communication-ms-graph@6.0.0
  - @memberjunction/communication-sendgrid@6.0.0
  - @memberjunction/content-autotagging@6.0.0
  - @memberjunction/doc-utils@6.0.0
  - @memberjunction/encryption@6.0.0
  - @memberjunction/external-data-sources@6.0.0
  - @memberjunction/external-data-source-mongodb@6.0.0
  - @memberjunction/external-data-source-mysql@6.0.0
  - @memberjunction/external-data-source-oracle@6.0.0
  - @memberjunction/external-data-source-postgres@6.0.0
  - @memberjunction/external-data-source-sqlserver@6.0.0
  - @memberjunction/external-data-source-snowflake@6.0.0
  - @memberjunction/integration-actions@6.0.0
  - @memberjunction/integration-connectors@6.0.0
  - @memberjunction/integration-engine@6.0.0
  - @memberjunction/core-entities@6.0.0
  - @memberjunction/core-entities-server@6.0.0
  - @memberjunction/data-context-server@6.0.0
  - @memberjunction/queue@6.0.0
  - @memberjunction/server@6.0.0
  - @memberjunction/storage@6.0.0
  - @memberjunction/messaging-adapters@6.0.0
  - @memberjunction/react-linter@6.0.0
  - @memberjunction/record-comparison@6.0.0
  - @memberjunction/record-set-processor@6.0.0
  - @memberjunction/scheduling-actions@6.0.0
  - @memberjunction/scheduling-engine-base@6.0.0
  - @memberjunction/scheduling-engine@6.0.0
  - @memberjunction/search-engine@6.0.0
  - @memberjunction/server-extensions-core@6.0.0
  - @memberjunction/templates@6.0.0
  - @memberjunction/testing-engine@6.0.0
  - @memberjunction/testing-integration@6.0.0
  - @memberjunction/esignature@6.0.0
  - @memberjunction/geo-core@6.0.0
  - @memberjunction/ai-provider-bundle@6.0.0
  - @memberjunction/esignature-docusign@6.0.0
  - @memberjunction/esignature-dropboxsign@6.0.0
  - @memberjunction/esignature-pandadoc@6.0.0
  - @memberjunction/ai-anthropic@6.0.0
  - @memberjunction/ai-assemblyai@6.0.0
  - @memberjunction/ai-azure@6.0.0
  - @memberjunction/ai-bedrock@6.0.0
  - @memberjunction/ai-betty-bot@6.0.0
  - @memberjunction/ai-blackforestlabs@6.0.0
  - @memberjunction/ai-cerebras@6.0.0
  - @memberjunction/ai-cohere@6.0.0
  - @memberjunction/ai-elevenlabs@6.0.0
  - @memberjunction/ai-fireworks@6.0.0
  - @memberjunction/ai-gemini@6.0.0
  - @memberjunction/ai-groq@6.0.0
  - @memberjunction/ai-heygen@6.0.0
  - @memberjunction/ai-huggingface@6.0.0
  - @memberjunction/ai-inception@6.0.0
  - @memberjunction/ai-inworld@6.0.0
  - @memberjunction/ai-lmstudio@6.0.0
  - @memberjunction/ai-llamacpp@6.0.0
  - @memberjunction/ai-local-embeddings@6.0.0
  - @memberjunction/ai-minimax@6.0.0
  - @memberjunction/ai-mistral@6.0.0
  - @memberjunction/ai-ollama@6.0.0
  - @memberjunction/ai-openai@6.0.0
  - @memberjunction/ai-openrouter@6.0.0
  - @memberjunction/ai-vertex@6.0.0
  - @memberjunction/ai-zhipu@6.0.0
  - @memberjunction/ai-xai@6.0.0

## 5.51.0

### Patch Changes

- Updated dependencies [c382605]
- Updated dependencies [1e048ef]
- Updated dependencies [a8fc549]
  - @memberjunction/server@5.51.0
  - @memberjunction/ai-agents@5.51.0
  - @memberjunction/codegen-lib@5.51.0
  - @memberjunction/core@5.51.0
  - @memberjunction/ai-agent-manager@5.51.0
  - @memberjunction/database-designer-core@5.51.0
  - @memberjunction/ai-form-builder@5.51.0
  - @memberjunction/predictive-studio@5.51.0
  - @memberjunction/core-actions@5.51.0
  - @memberjunction/action-runtime-host@5.51.0
  - @memberjunction/messaging-adapters@5.51.0
  - @memberjunction/record-set-processor@5.51.0
  - @memberjunction/scheduling-engine@5.51.0
  - @memberjunction/testing-engine@5.51.0
  - @memberjunction/ai-engine-base@5.51.0
  - @memberjunction/ai-core-plus@5.51.0
  - @memberjunction/database-designer-actions@5.51.0
  - @memberjunction/tag-engine-base@5.51.0
  - @memberjunction/computer-use-engine@5.51.0
  - @memberjunction/ai-prompts@5.51.0
  - @memberjunction/ai-recommendations-rex@5.51.0
  - @memberjunction/ai-bridge-livekit@5.51.0
  - @memberjunction/ai-bridge-ringcentral@5.51.0
  - @memberjunction/ai-bridge-teams@5.51.0
  - @memberjunction/ai-bridge-twilio@5.51.0
  - @memberjunction/ai-bridge-vonage@5.51.0
  - @memberjunction/ai-bridge-server@5.51.0
  - @memberjunction/remote-browser-selfhost@5.51.0
  - @memberjunction/remote-browser-server@5.51.0
  - @memberjunction/ai-reranker@5.51.0
  - @memberjunction/ai-segmentation@5.51.0
  - @memberjunction/ai-vector-dupe@5.51.0
  - @memberjunction/ai-vectors-memory@5.51.0
  - @memberjunction/ai-vectors-pinecone@5.51.0
  - @memberjunction/ai-vectors-qdrant@5.51.0
  - @memberjunction/ai-vectors-sqlserver@5.51.0
  - @memberjunction/ai-vectors-pgvector@5.51.0
  - @memberjunction/actions-apollo@5.51.0
  - @memberjunction/actions-base@5.51.0
  - @memberjunction/actions-bizapps-accounting@5.51.0
  - @memberjunction/actions-bizapps-crm@5.51.0
  - @memberjunction/actions-bizapps-formbuilders@5.51.0
  - @memberjunction/actions-bizapps-lms@5.51.0
  - @memberjunction/actions-bizapps-social@5.51.0
  - @memberjunction/actions-content-autotag@5.51.0
  - @memberjunction/actions@5.51.0
  - @memberjunction/archiving-action@5.51.0
  - @memberjunction/archiving-engine@5.51.0
  - @memberjunction/auth-providers@5.51.0
  - @memberjunction/communication-types@5.51.0
  - @memberjunction/entity-communications-base@5.51.0
  - @memberjunction/communication-ms-graph@5.51.0
  - @memberjunction/communication-sendgrid@5.51.0
  - @memberjunction/content-autotagging@5.51.0
  - @memberjunction/doc-utils@5.51.0
  - @memberjunction/encryption@5.51.0
  - @memberjunction/external-data-sources@5.51.0
  - @memberjunction/external-data-source-mongodb@5.51.0
  - @memberjunction/external-data-source-mysql@5.51.0
  - @memberjunction/external-data-source-oracle@5.51.0
  - @memberjunction/external-data-source-postgres@5.51.0
  - @memberjunction/external-data-source-sqlserver@5.51.0
  - @memberjunction/external-data-source-snowflake@5.51.0
  - @memberjunction/integration-actions@5.51.0
  - @memberjunction/integration-connectors@5.51.0
  - @memberjunction/integration-engine@5.51.0
  - @memberjunction/core-entities@5.51.0
  - @memberjunction/core-entities-server@5.51.0
  - @memberjunction/data-context-server@5.51.0
  - @memberjunction/queue@5.51.0
  - @memberjunction/storage@5.51.0
  - @memberjunction/react-linter@5.51.0
  - @memberjunction/record-comparison@5.51.0
  - @memberjunction/scheduling-actions@5.51.0
  - @memberjunction/scheduling-engine-base@5.51.0
  - @memberjunction/search-engine@5.51.0
  - @memberjunction/server-extensions-core@5.51.0
  - @memberjunction/templates@5.51.0
  - @memberjunction/testing-integration@5.51.0
  - @memberjunction/esignature@5.51.0
  - @memberjunction/geo-core@5.51.0
  - @memberjunction/ai-provider-bundle@5.51.0
  - @memberjunction/esignature-docusign@5.51.0
  - @memberjunction/esignature-dropboxsign@5.51.0
  - @memberjunction/esignature-pandadoc@5.51.0
  - @memberjunction/ai-anthropic@5.51.0
  - @memberjunction/ai-assemblyai@5.51.0
  - @memberjunction/ai-azure@5.51.0
  - @memberjunction/ai-bedrock@5.51.0
  - @memberjunction/ai-betty-bot@5.51.0
  - @memberjunction/ai-blackforestlabs@5.51.0
  - @memberjunction/ai-cerebras@5.51.0
  - @memberjunction/ai-cohere@5.51.0
  - @memberjunction/ai-elevenlabs@5.51.0
  - @memberjunction/ai-fireworks@5.51.0
  - @memberjunction/ai-gemini@5.51.0
  - @memberjunction/ai-groq@5.51.0
  - @memberjunction/ai-heygen@5.51.0
  - @memberjunction/ai-huggingface@5.51.0
  - @memberjunction/ai-inception@5.51.0
  - @memberjunction/ai-inworld@5.51.0
  - @memberjunction/ai-lmstudio@5.51.0
  - @memberjunction/ai-llamacpp@5.51.0
  - @memberjunction/ai-local-embeddings@5.51.0
  - @memberjunction/ai-minimax@5.51.0
  - @memberjunction/ai-mistral@5.51.0
  - @memberjunction/ai-ollama@5.51.0
  - @memberjunction/ai-openai@5.51.0
  - @memberjunction/ai-openrouter@5.51.0
  - @memberjunction/ai-vertex@5.51.0
  - @memberjunction/ai-zhipu@5.51.0
  - @memberjunction/ai-xai@5.51.0

## 5.50.0

### Patch Changes

- 623dfc5: Break CodeGen FK cycle between AIAgentRun, AIPromptRun, and ConversationDetail. Move SummaryPromptRunID from ConversationDetail to a new ConversationCompactionRun audit table. Remove AgentRunID from AIPromptRun (derivable via AIAgentRunStep.TargetLogID). Remove agentRunId from AIPromptParams and all write sites across the prompt/agent stack.
- Updated dependencies [938ae80]
- Updated dependencies [623dfc5]
- Updated dependencies [54a037f]
- Updated dependencies [8ce3356]
- Updated dependencies [12691e3]
- Updated dependencies [1afdc40]
- Updated dependencies [dd04a24]
- Updated dependencies [ce6374c]
- Updated dependencies [a3bd648]
- Updated dependencies [fab223d]
- Updated dependencies [86832fa]
- Updated dependencies [deb02b4]
- Updated dependencies [8b4c6b2]
- Updated dependencies [0686d52]
- Updated dependencies [9efcfe6]
- Updated dependencies [c7b6710]
- Updated dependencies [764d6f6]
- Updated dependencies [408e4bf]
- Updated dependencies [0ba33b3]
- Updated dependencies [1e0008f]
- Updated dependencies [03fc891]
- Updated dependencies [76c0ffb]
- Updated dependencies [dd04a24]
  - @memberjunction/core-entities@5.50.0
  - @memberjunction/core@5.50.0
  - @memberjunction/ai-agents@5.50.0
  - @memberjunction/ai-core-plus@5.50.0
  - @memberjunction/ai-prompts@5.50.0
  - @memberjunction/computer-use-engine@5.50.0
  - @memberjunction/server@5.50.0
  - @memberjunction/codegen-lib@5.50.0
  - @memberjunction/content-autotagging@5.50.0
  - @memberjunction/actions-content-autotag@5.50.0
  - @memberjunction/external-data-sources@5.50.0
  - @memberjunction/testing-integration@5.50.0
  - @memberjunction/communication-types@5.50.0
  - @memberjunction/communication-ms-graph@5.50.0
  - @memberjunction/ai-segmentation@5.50.0
  - @memberjunction/search-engine@5.50.0
  - @memberjunction/core-entities-server@5.50.0
  - @memberjunction/integration-engine@5.50.0
  - @memberjunction/communication-sendgrid@5.50.0
  - @memberjunction/actions-base@5.50.0
  - @memberjunction/core-actions@5.50.0
  - @memberjunction/integration-connectors@5.50.0
  - @memberjunction/storage@5.50.0
  - @memberjunction/testing-engine@5.50.0
  - @memberjunction/ai-agent-manager@5.50.0
  - @memberjunction/ai-engine-base@5.50.0
  - @memberjunction/database-designer-actions@5.50.0
  - @memberjunction/database-designer-core@5.50.0
  - @memberjunction/ai-form-builder@5.50.0
  - @memberjunction/tag-engine-base@5.50.0
  - @memberjunction/predictive-studio@5.50.0
  - @memberjunction/ai-recommendations-rex@5.50.0
  - @memberjunction/ai-bridge-livekit@5.50.0
  - @memberjunction/ai-bridge-ringcentral@5.50.0
  - @memberjunction/ai-bridge-teams@5.50.0
  - @memberjunction/ai-bridge-twilio@5.50.0
  - @memberjunction/ai-bridge-vonage@5.50.0
  - @memberjunction/ai-bridge-server@5.50.0
  - @memberjunction/remote-browser-server@5.50.0
  - @memberjunction/ai-reranker@5.50.0
  - @memberjunction/ai-vector-dupe@5.50.0
  - @memberjunction/actions-apollo@5.50.0
  - @memberjunction/actions-bizapps-accounting@5.50.0
  - @memberjunction/actions-bizapps-crm@5.50.0
  - @memberjunction/actions-bizapps-formbuilders@5.50.0
  - @memberjunction/actions-bizapps-lms@5.50.0
  - @memberjunction/actions-bizapps-social@5.50.0
  - @memberjunction/actions@5.50.0
  - @memberjunction/action-runtime-host@5.50.0
  - @memberjunction/archiving-engine@5.50.0
  - @memberjunction/entity-communications-base@5.50.0
  - @memberjunction/doc-utils@5.50.0
  - @memberjunction/encryption@5.50.0
  - @memberjunction/external-data-source-mongodb@5.50.0
  - @memberjunction/external-data-source-mysql@5.50.0
  - @memberjunction/external-data-source-oracle@5.50.0
  - @memberjunction/external-data-source-postgres@5.50.0
  - @memberjunction/external-data-source-sqlserver@5.50.0
  - @memberjunction/external-data-source-snowflake@5.50.0
  - @memberjunction/integration-actions@5.50.0
  - @memberjunction/queue@5.50.0
  - @memberjunction/messaging-adapters@5.50.0
  - @memberjunction/react-linter@5.50.0
  - @memberjunction/record-comparison@5.50.0
  - @memberjunction/record-set-processor@5.50.0
  - @memberjunction/scheduling-actions@5.50.0
  - @memberjunction/scheduling-engine-base@5.50.0
  - @memberjunction/scheduling-engine@5.50.0
  - @memberjunction/templates@5.50.0
  - @memberjunction/esignature@5.50.0
  - @memberjunction/geo-core@5.50.0
  - @memberjunction/remote-browser-selfhost@5.50.0
  - @memberjunction/ai-vectors-memory@5.50.0
  - @memberjunction/ai-vectors-pinecone@5.50.0
  - @memberjunction/ai-vectors-qdrant@5.50.0
  - @memberjunction/ai-vectors-sqlserver@5.50.0
  - @memberjunction/ai-vectors-pgvector@5.50.0
  - @memberjunction/archiving-action@5.50.0
  - @memberjunction/auth-providers@5.50.0
  - @memberjunction/data-context-server@5.50.0
  - @memberjunction/server-extensions-core@5.50.0
  - @memberjunction/ai-anthropic@5.50.0
  - @memberjunction/ai-assemblyai@5.50.0
  - @memberjunction/ai-azure@5.50.0
  - @memberjunction/ai-bedrock@5.50.0
  - @memberjunction/ai-betty-bot@5.50.0
  - @memberjunction/ai-blackforestlabs@5.50.0
  - @memberjunction/ai-cerebras@5.50.0
  - @memberjunction/ai-cohere@5.50.0
  - @memberjunction/ai-elevenlabs@5.50.0
  - @memberjunction/ai-fireworks@5.50.0
  - @memberjunction/ai-gemini@5.50.0
  - @memberjunction/ai-groq@5.50.0
  - @memberjunction/ai-heygen@5.50.0
  - @memberjunction/ai-huggingface@5.50.0
  - @memberjunction/ai-inception@5.50.0
  - @memberjunction/ai-inworld@5.50.0
  - @memberjunction/ai-lmstudio@5.50.0
  - @memberjunction/ai-llamacpp@5.50.0
  - @memberjunction/ai-local-embeddings@5.50.0
  - @memberjunction/ai-minimax@5.50.0
  - @memberjunction/ai-mistral@5.50.0
  - @memberjunction/ai-ollama@5.50.0
  - @memberjunction/ai-openai@5.50.0
  - @memberjunction/ai-openrouter@5.50.0
  - @memberjunction/ai-vertex@5.50.0
  - @memberjunction/ai-zhipu@5.50.0
  - @memberjunction/ai-xai@5.50.0
  - @memberjunction/ai-provider-bundle@5.50.0
  - @memberjunction/esignature-docusign@5.50.0
  - @memberjunction/esignature-dropboxsign@5.50.0
  - @memberjunction/esignature-pandadoc@5.50.0

## 5.49.0

### Patch Changes

- 6c910ef: Dialect-aware query extraction with QuerySQL-triggered re-extraction, PG double-quoted identifier unwrapping in SQL parser, lazy-load QueryEngine in MJQuerySQLEntityServer, and suppress full_access scope probe from API key usage logs
- 1a15bd2: Add the **"Integration Test" `TestType`** — a headless, metadata-driven integration tier that runs the real MJ provider stack (live SQL Server / GraphQL, real cache managers + engines, real entity saves; no browser, no mocks) inside the Testing Framework, focused first on cache-integrity. The standalone `tsx` cache suites in `packages/MJServer/integration-test-scripts/` are graduated into first-class check bundles on one shared registry, so the same definitions run identically via the `npm run test:integration` aggregator **and** via `mj test` / `TestRun` (the `IntegrationTestDriver`) — a single source of truth.

  **New package `@memberjunction/testing-integration`.** Dedicated-process bootstrap that installs an instrumented `LocalCacheManager` as the first caller (`bootstrapIntegrationServer` / `bootstrapIntegrationClient` / `installInstrumentedCacheFirst`, gated by `MJ_INTEGRATION_TEST=1`); the `IntegrationCheckRegistry` + `NamedCheck` contract; the `InstrumentedLocalStorageProvider` / `UniqueFilter` / `TestRunner` / `ai-verify` proof primitives; and the `IntegrationTestDriver` (`@RegisterClass(BaseTestDriver, 'IntegrationTestDriver')`), which dispatches a Test's configured bundles against one bootstrapped context and maps each check to an `OracleResult`. `@memberjunction/testing-cli`'s run/suite commands install the instrumented cache first under `MJ_INTEGRATION_TEST=1` (byte-for-byte unchanged otherwise); the old `lib/harness.ts` becomes a thin re-export shim. The pre-built `@memberjunction/server-bootstrap` class-registration manifest is regenerated (and the package gains a `@memberjunction/testing-integration` dependency) so `IntegrationTestDriver` is registered in-process and survives tree-shaking.

  **Graduated check bundles (single source of truth).** Every standalone suite is now a thin dispatcher of a registry bundle with a metadata `Test` record (IT01–IT23) joined to an "Integration Tests" suite:
  - **Deterministic server:** `server-cache` (S1–S31), `runquery-cache`, `dataset-cache`, `aggregates-cache` (AGG1–3), `record-process`, `record-process-facade`, `scheduled-jobs`, `field-rules-bulk-update`, `remote-operations`, `ai-skills`, `api-keys`, `predictive-studio` seams, `rls-isolation` (RLS1–RLS10 — the two overlapping RLS implementations were merged into one canonical bundle), plus the final three graduated in this pass: `lists` (LS1–3, keyset pagination), `open-app-teardown` (OAT1–2, the FK-graph cascade + link-less Application cleanup — adds a `@memberjunction/open-app-engine` dependency), and `user-routines` (UR1–16, the entity servers + dispatcher end-to-end).
  - **Deterministic client** (needs a live MJAPI; skips cleanly otherwise): `remote-op-wire-progress` (the client bootstrap now derives a `ws(s)://` subscription URL from the HTTP endpoint so the RO-3 progress WebSocket actually connects — it previously passed an empty `wsurl` and threw `Invalid URL` the moment a live MJAPI was reachable, so the check could never pass), and `rls-isolation-client` (RLS7 — the client smart-cache companion to `rls-isolation`, now given its own seeded-Skip IT record instead of being a driver-only orphan).
  - **Live-model** (`RUN_AGENT_TESTS`): `prompt-runner`, `agent-runner`, `concurrent`, `remote-op-ai-authoring`.

  **tsx↔metadata sibling parity is now enforced.** The check logic lives once in a registry bundle; its two "siblings" are a `tsx` dispatcher script and a metadata `Test` record — both thin pointers. A new `sibling-parity.test.ts` drift-check (unit test) fails the build if any registered bundle is missing a dispatcher or an IT record, or if either points at a non-existent bundle (a small, reasoned `NO_TSX_DISPATCHER` allowlist covers deliberately driver/MJAPI-only bundles like `rls-isolation-client`). Backed by a new `IntegrationCheckRegistry.GetBundleNames()`; the coverage-loss guard was extended to the three new bundles. This closed the last three un-graduated `tsx` suites and the one registry-only bundle so all bundles now have both siblings.

  **Tiering & gating.** A single tier model (`tiers.ts`: `deterministic` | `mutation` | `live-model`, with `IsTierEnabled()` reading `RUN_MUTATION_TESTS` / `RUN_AGENT_TESTS`) is honored identically by the aggregator and the driver, so a flag skip-passes the same way on both paths.

  **Engine-level fixture lifecycle.** A per-bundle `BundleLifecycle` (Setup → run → Teardown in FK-safe order) plus suite-scoped `SuiteFixtureContext` (`@memberjunction/testing-engine-base`) with additive `BaseTestDriver.SetupSuite()` / `TeardownSuite()` hooks; `TestEngine.RunSuite` guarantees teardown + run-status update in a `finally` (pass / fail / thrown `Execute` / timeout), and a thrown `Execute` now resolves to a `Status='Error'` `TestRun` instead of wedging `'Running'`. Mutating suites self-clean identically on both front-ends.

  **RLS / multi-user cache isolation.** New version-controlled seed metadata — a purpose-built **"Integration Test: RLS Scoped Reader"** role (scoped read on `MJ: AI Agent Runs` via `UserID = '{{UserID}}'` and nothing else) plus three inert, login-less test accounts — so the strongest RLS checks (fingerprint divergence / server-superset no-cross-serve / live no-leak) **execute for real** instead of skipping on an admin-only DB. Accounts are `Type='User'`, no auth linkage, clearly named, safe to delete. **The test-only integration records — the IT01–IT23 Tests, the integration suite, AND these RLS principals — live in a dedicated optional sibling root `metadata-optional/integration-test/`, NOT the default-pushed `metadata/` tree**, so none of it (least of all the synthetic `IsActive` accounts) ever reaches a production DB that only syncs `metadata/`. (The inert `Integration Test` TestType definition stays in normal `metadata/test-types/` — it's just a type row, no data or security surface — and the IT records `@lookup` it by name.) Seed the optional records with `mj sync push --dir=metadata-optional/integration-test`; the RLS checks skip-as-pass (with the exact push command logged) when absent.

  **Dashboard legibility.** The custom `MJ: Test Runs` form's `getCheckResults()` now reads `ResultDetails` as the bare `OracleResult[]` the engine actually writes (fixing per-check rendering for all engine runs; mapping extracted into an Angular-free, unit-tested `test-run-checks.ts`), and the runs view binds `<mj-execution-context>` to the run's machine/CI fields. The Test Run dialog's "Execution Failed" banner no longer renders empty — a `failureMessage` getter falls back through top-level `errorMessage` → a synthesized per-test summary → the single test's message → a generic note (applies to every TestType).

  **CI / release gate.** New `run-all.ts` aggregator + root `npm run test:integration` spawn each deterministic server suite in its own process (so each owns `LocalCacheManager.Initialize` as first caller) and collapse the per-suite `0/1/2` exit codes into one. The deterministic SQL Server tier is a blocking PR gate.

  **Cross-platform & cross-server seams.** `DbConfig` gains a `Platform` field (`DB_PLATFORM` ∈ {sqlserver, postgresql}, default sqlserver) and `bootstrapIntegrationServer` dispatches accordingly (the PG path ships behind the tracked PG user-cache prerequisite; no PG CI lane yet). A `RUN_CROSS_SERVER=1` spec proves a `Save()` in one MJAPI invalidates a cached read in a second sharing one DB + Redis.

  **RunView cache-layer fixes (`@memberjunction/core`).** Four real bugs the new suites surfaced, fixed in `localCacheManager.ts` + `providerBase.ts`:
  - **SECURITY:** the cache-hit path returned _before_ the DB provider's read-permission gate, so a user lacking `CanRead` could be served rows a permitted user had warmed (an observed cross-user data leak). `PreRunView` and the `RunViews` batch now skip the cache when the user lacks read permission on the entity, falling through to the DB path's proper denial (server-cache S31).
  - **SECURITY:** closed the **ViewID-only** variant of that bypass. The S31 gate keys off the entity resolved from `params.EntityName`; a `ViewID`/`ViewName`-only request (the Explorer-standard saved-view shape) resolved no entity there, so a read-denied user could still hit a slot a permitted user warmed for the same ViewID. `ProviderBase.cacheDeniedForViewOnlyRequest` (both cache paths) now resolves `ViewEntity` synchronously and applies the `CanRead` gate, or **fails closed** for a `ViewID`/`ViewName`-only request whose entity is only known after the async view lookup the cache-hit path skips. This also closes the RLS cross-serve for view-by-ID (two differently-scoped users no longer share a ViewID slot). Pinned by `providerBase.viewOnlyCacheGate.test.ts` + integration check server-cache **S31b** (**operators: prioritize this upgrade — S31 + S31b are both data-leak fixes**).
  - **SECURITY:** a **stored view's identity** now participates in the RunView cache fingerprint (`vw:` segment). A saved view carries its own server-side `WhereClause` that is not reflected in `params.ExtraFilter`, so a filtered view and a plain unfiltered read of the same entity previously produced identical fingerprints and cross-served — the view was handed the unfiltered slot and returned rows _outside its own WhereClause_. Keyed by ViewID / ViewName / ViewEntity PK, appended only when a view identifier is present → plain entity+filter fingerprints stay byte-identical, no cache invalidation (server-cache S29).
  - **`IgnoreMaxRows`** now participates in the RunView cache fingerprint, so an `IgnoreMaxRows` request no longer collides with (and is served) the capped slot for the same entity. Appended only when true → existing fingerprints stay byte-identical, no cache invalidation (server-cache S28).
  - **`AggregateResults`** are remapped to the caller's requested order on a cache hit; the aggregate fingerprint is order-insensitive by design, so a reordered request must not inherit the warming caller's order (aggregates-cache AGG3).

  **Review-response hardening (PR #3020).** Beyond S31b above: a lifecycle bundle's `Setup` and `Teardown` now run inside ONE `try/finally` on both front-ends (driver + tsx dispatchers), and every mutating fixture publishes its handle up-front + populates it as records are created — so a mid-`Setup` crash still tears down whatever was created instead of orphaning it (`runquery-cache` aligned to the shared lifecycle pattern). A single hung check is now bounded by the remaining run budget (a per-check race) instead of running past the driver timeout forever. The integration CI gate's trigger surface was widened (`migrations/**`, the `metadata-optional/**` root, `mj.config.cjs`/`tsconfig*`/`turbo.json`) and given a `push:` backstop mirroring the unit-test gate; the non-`Active` suite-membership exclusion is now surfaced with a concise always-on log; the testing CLI fails fast when it cannot install the instrumented cache first; and the sibling-parity drift-check was extended to cover the `run-all.ts` aggregator wiring and suite-join membership. `mj sync push` now honors `MJ_MIGRATION_REQUEST_TIMEOUT` (MetadataSync's env-driven config defaults, mirroring MJCLI) so the CI metadata push gets the same cold-server request-timeout headroom as `mj migrate` — mssql's 15s default could otherwise abort the push mid-transaction under embedding-on-save + engine-load latency on a cold runner.

  One related cache gap is **deliberately deferred** and documented in-check as a self-healing skip-as-pass: cross-entity **denormalization** invalidation (server-cache S30) — renaming a parent record does not invalidate cached child rows that denormalize its name, because invalidation keys on the changed entity, not on dependent entities. Fixing it requires fanning invalidation out to dependent entities (a broad, higher-risk change), tracked separately; the check re-arms automatically once that lands.

  All changes are additive / back-compat. Verified live against `mj_integrations` via both the `tsx` scripts and the `IntegrationTestDriver` (server-cache 31/31 with `RUN_MUTATION_TESTS`, aggregates-cache 3/3, rls-isolation 9/9; MJCore unit tests 1484/1484, testing-integration 145/145, testing-engine 45/45, testing-cli 23/23); golden-equivalence (`scripts/integration-golden-diff.mjs`) enforces no coverage loss between the two front-ends.

- e945700: Fix a null-dereference crash when a `RunView` with `ResultType: 'entity_object'` (or a `Fields` projection) materializes an entity whose registered class cannot be constructed in the current runtime context — for example a server-only `*EntityServer` subclass instantiated inside a client/GraphQL process, where its constructor intentionally throws. `ProviderBase.GetEntityObject` now falls back to the generic `BaseEntity` (the same class a context without that subclass registered — a real browser client — resolves), and `TransformSimpleObjectToEntityObject` emits a clear, actionable error instead of dereferencing `null.constructor`. Surfaced by a client-first integration RunView sweep across all entities. Also corrects the ServerBootstrap class-registration manifest count constant (975 → 976) to match the actual registration array length.
- Updated dependencies [486b276]
- Updated dependencies [5e93c10]
- Updated dependencies [463aa51]
- Updated dependencies [c5e4b9e]
- Updated dependencies [4c441dd]
- Updated dependencies [0e52ff6]
- Updated dependencies [1e5b9b2]
- Updated dependencies [a8cb2b6]
- Updated dependencies [3d0255b]
- Updated dependencies [243523e]
- Updated dependencies [88d707b]
- Updated dependencies [7af258e]
- Updated dependencies [ea945da]
- Updated dependencies [7db8ef5]
- Updated dependencies [a7733a9]
- Updated dependencies [3b23275]
- Updated dependencies [505c8b5]
- Updated dependencies [693973b]
- Updated dependencies [ebe5b88]
- Updated dependencies [6c910ef]
- Updated dependencies [88d707b]
- Updated dependencies [48fa886]
- Updated dependencies [314f667]
- Updated dependencies [70113b1]
- Updated dependencies [1a15bd2]
- Updated dependencies [f1ab36f]
- Updated dependencies [4a03c37]
- Updated dependencies [38c69a6]
- Updated dependencies [7d6e8fb]
- Updated dependencies [b64efd1]
- Updated dependencies [d23aa89]
- Updated dependencies [b52ffa8]
- Updated dependencies [de86aa5]
- Updated dependencies [85575cf]
- Updated dependencies [9fb3fda]
- Updated dependencies [5473e9a]
- Updated dependencies [3355951]
- Updated dependencies [9e2278c]
- Updated dependencies [bc388e3]
- Updated dependencies [42fc86b]
- Updated dependencies [373c5f6]
- Updated dependencies [9c07270]
- Updated dependencies [e945700]
- Updated dependencies [1475e6c]
- Updated dependencies [6d0ec83]
- Updated dependencies [15e3017]
- Updated dependencies [fc1c693]
- Updated dependencies [70c658c]
- Updated dependencies [b5a8e3f]
- Updated dependencies [9d6e3d9]
- Updated dependencies [78a5e44]
  - @memberjunction/codegen-lib@5.49.0
  - @memberjunction/server@5.49.0
  - @memberjunction/core@5.49.0
  - @memberjunction/ai-agents@5.49.0
  - @memberjunction/ai-core-plus@5.49.0
  - @memberjunction/ai-prompts@5.49.0
  - @memberjunction/core-entities@5.49.0
  - @memberjunction/core-entities-server@5.49.0
  - @memberjunction/testing-integration@5.49.0
  - @memberjunction/communication-types@5.49.0
  - @memberjunction/communication-sendgrid@5.49.0
  - @memberjunction/communication-ms-graph@5.49.0
  - @memberjunction/scheduling-engine@5.49.0
  - @memberjunction/core-actions@5.49.0
  - @memberjunction/auth-providers@5.49.0
  - @memberjunction/ai-cohere@5.49.0
  - @memberjunction/ai-gemini@5.49.0
  - @memberjunction/ai-mistral@5.49.0
  - @memberjunction/ai-azure@5.49.0
  - @memberjunction/ai-bedrock@5.49.0
  - @memberjunction/actions@5.49.0
  - @memberjunction/integration-engine@5.49.0
  - @memberjunction/testing-engine@5.49.0
  - @memberjunction/ai-anthropic@5.49.0
  - @memberjunction/ai-betty-bot@5.49.0
  - @memberjunction/ai-cerebras@5.49.0
  - @memberjunction/ai-fireworks@5.49.0
  - @memberjunction/ai-groq@5.49.0
  - @memberjunction/ai-inception@5.49.0
  - @memberjunction/ai-lmstudio@5.49.0
  - @memberjunction/ai-ollama@5.49.0
  - @memberjunction/ai-openai@5.49.0
  - @memberjunction/predictive-studio@5.49.0
  - @memberjunction/ai-xai@5.49.0
  - @memberjunction/ai-huggingface@5.49.0
  - @memberjunction/ai-vectors-pinecone@5.49.0
  - @memberjunction/search-engine@5.49.0
  - @memberjunction/templates@5.49.0
  - @memberjunction/ai-agent-manager@5.49.0
  - @memberjunction/ai-engine-base@5.49.0
  - @memberjunction/database-designer-actions@5.49.0
  - @memberjunction/database-designer-core@5.49.0
  - @memberjunction/ai-form-builder@5.49.0
  - @memberjunction/tag-engine-base@5.49.0
  - @memberjunction/computer-use-engine@5.49.0
  - @memberjunction/ai-recommendations-rex@5.49.0
  - @memberjunction/ai-bridge-livekit@5.49.0
  - @memberjunction/ai-bridge-ringcentral@5.49.0
  - @memberjunction/ai-bridge-teams@5.49.0
  - @memberjunction/ai-bridge-twilio@5.49.0
  - @memberjunction/ai-bridge-vonage@5.49.0
  - @memberjunction/ai-bridge-server@5.49.0
  - @memberjunction/remote-browser-selfhost@5.49.0
  - @memberjunction/remote-browser-server@5.49.0
  - @memberjunction/ai-reranker@5.49.0
  - @memberjunction/ai-vector-dupe@5.49.0
  - @memberjunction/ai-vectors-memory@5.49.0
  - @memberjunction/ai-vectors-qdrant@5.49.0
  - @memberjunction/ai-vectors-sqlserver@5.49.0
  - @memberjunction/ai-vectors-pgvector@5.49.0
  - @memberjunction/actions-apollo@5.49.0
  - @memberjunction/actions-base@5.49.0
  - @memberjunction/actions-bizapps-accounting@5.49.0
  - @memberjunction/actions-bizapps-crm@5.49.0
  - @memberjunction/actions-bizapps-formbuilders@5.49.0
  - @memberjunction/actions-bizapps-lms@5.49.0
  - @memberjunction/actions-bizapps-social@5.49.0
  - @memberjunction/actions-content-autotag@5.49.0
  - @memberjunction/action-runtime-host@5.49.0
  - @memberjunction/archiving-action@5.49.0
  - @memberjunction/archiving-engine@5.49.0
  - @memberjunction/entity-communications-base@5.49.0
  - @memberjunction/content-autotagging@5.49.0
  - @memberjunction/doc-utils@5.49.0
  - @memberjunction/encryption@5.49.0
  - @memberjunction/external-data-sources@5.49.0
  - @memberjunction/external-data-source-mongodb@5.49.0
  - @memberjunction/external-data-source-mysql@5.49.0
  - @memberjunction/external-data-source-oracle@5.49.0
  - @memberjunction/external-data-source-postgres@5.49.0
  - @memberjunction/external-data-source-sqlserver@5.49.0
  - @memberjunction/external-data-source-snowflake@5.49.0
  - @memberjunction/integration-actions@5.49.0
  - @memberjunction/integration-connectors@5.49.0
  - @memberjunction/data-context-server@5.49.0
  - @memberjunction/queue@5.49.0
  - @memberjunction/storage@5.49.0
  - @memberjunction/messaging-adapters@5.49.0
  - @memberjunction/react-linter@5.49.0
  - @memberjunction/record-comparison@5.49.0
  - @memberjunction/record-set-processor@5.49.0
  - @memberjunction/scheduling-actions@5.49.0
  - @memberjunction/scheduling-engine-base@5.49.0
  - @memberjunction/server-extensions-core@5.49.0
  - @memberjunction/esignature@5.49.0
  - @memberjunction/geo-core@5.49.0
  - @memberjunction/ai-assemblyai@5.49.0
  - @memberjunction/ai-blackforestlabs@5.49.0
  - @memberjunction/ai-elevenlabs@5.49.0
  - @memberjunction/ai-heygen@5.49.0
  - @memberjunction/ai-inworld@5.49.0
  - @memberjunction/ai-llamacpp@5.49.0
  - @memberjunction/ai-local-embeddings@5.49.0
  - @memberjunction/ai-minimax@5.49.0
  - @memberjunction/ai-openrouter@5.49.0
  - @memberjunction/ai-vertex@5.49.0
  - @memberjunction/ai-zhipu@5.49.0
  - @memberjunction/esignature-docusign@5.49.0
  - @memberjunction/esignature-dropboxsign@5.49.0
  - @memberjunction/esignature-pandadoc@5.49.0
  - @memberjunction/ai-provider-bundle@5.49.0

## 5.48.0

### Minor Changes

- c20723a: Add a self-hosted **HuggingFace speech-to-speech** realtime (voice) provider, sitting side-by-side with the cloud realtime providers (OpenAI, Gemini, ElevenLabs, AssemblyAI) with no host changes. It treats HuggingFace's open-source VAD → STT → LLM → TTS stack (in its OpenAI-Realtime-compatible `/v1/realtime` mode) as a `Realtime` model — private-by-design (audio never leaves owned infrastructure), cost-free, and component-swappable.

  Because the endpoint is self-hosted, the shipped client-direct audio topology runs through a new provider-agnostic **MJAPI realtime proxy**: the driver mints a one-time ticket into a shared `RealtimeProxyRegistry` (`@memberjunction/ai`) and hands the browser a `wss://<mjapi-public>/realtime-proxy?ticket=…` URL, so the internal endpoint + auth never reach the browser and the box needs no browser-facing ingress. Adds the new `@memberjunction/ai-huggingface` driver package, the `HuggingFaceRealtimeClient` (`@memberjunction/ai-realtime-client`), the `RealtimeProxyServer` + single upgrade-router in `@memberjunction/server`, the class-registration manifest entry (`@memberjunction/server-bootstrap`), and the client-load wiring (`@memberjunction/ng-conversations`), plus the `Hugging Face` vendor + `HuggingFace Speech-to-Speech` model metadata (low PowerRank — opt-in). Additive only; endpoint/auth/sample-rate are deployment config.

### Patch Changes

- Updated dependencies [09e1b4b]
- Updated dependencies [80223ad]
- Updated dependencies [8a88366]
- Updated dependencies [2143b98]
- Updated dependencies [c20723a]
- Updated dependencies [a94bd16]
- Updated dependencies [bda123a]
- Updated dependencies [f613d0d]
  - @memberjunction/core@5.48.0
  - @memberjunction/server@5.48.0
  - @memberjunction/codegen-lib@5.48.0
  - @memberjunction/external-data-source-sqlserver@5.48.0
  - @memberjunction/ai-agents@5.48.0
  - @memberjunction/ai-huggingface@5.48.0
  - @memberjunction/core-actions@5.48.0
  - @memberjunction/core-entities@5.48.0
  - @memberjunction/core-entities-server@5.48.0
  - @memberjunction/ai-agent-manager@5.48.0
  - @memberjunction/ai-engine-base@5.48.0
  - @memberjunction/ai-core-plus@5.48.0
  - @memberjunction/database-designer-actions@5.48.0
  - @memberjunction/database-designer-core@5.48.0
  - @memberjunction/ai-form-builder@5.48.0
  - @memberjunction/tag-engine-base@5.48.0
  - @memberjunction/computer-use-engine@5.48.0
  - @memberjunction/predictive-studio@5.48.0
  - @memberjunction/ai-prompts@5.48.0
  - @memberjunction/ai-recommendations-rex@5.48.0
  - @memberjunction/ai-bridge-livekit@5.48.0
  - @memberjunction/ai-bridge-ringcentral@5.48.0
  - @memberjunction/ai-bridge-teams@5.48.0
  - @memberjunction/ai-bridge-twilio@5.48.0
  - @memberjunction/ai-bridge-vonage@5.48.0
  - @memberjunction/ai-bridge-server@5.48.0
  - @memberjunction/remote-browser-selfhost@5.48.0
  - @memberjunction/remote-browser-server@5.48.0
  - @memberjunction/ai-reranker@5.48.0
  - @memberjunction/ai-vector-dupe@5.48.0
  - @memberjunction/ai-vectors-memory@5.48.0
  - @memberjunction/ai-vectors-pinecone@5.48.0
  - @memberjunction/ai-vectors-qdrant@5.48.0
  - @memberjunction/ai-vectors-sqlserver@5.48.0
  - @memberjunction/ai-vectors-pgvector@5.48.0
  - @memberjunction/actions-apollo@5.48.0
  - @memberjunction/actions-base@5.48.0
  - @memberjunction/actions-bizapps-accounting@5.48.0
  - @memberjunction/actions-bizapps-crm@5.48.0
  - @memberjunction/actions-bizapps-formbuilders@5.48.0
  - @memberjunction/actions-bizapps-lms@5.48.0
  - @memberjunction/actions-bizapps-social@5.48.0
  - @memberjunction/actions-content-autotag@5.48.0
  - @memberjunction/actions@5.48.0
  - @memberjunction/action-runtime-host@5.48.0
  - @memberjunction/archiving-action@5.48.0
  - @memberjunction/archiving-engine@5.48.0
  - @memberjunction/auth-providers@5.48.0
  - @memberjunction/communication-types@5.48.0
  - @memberjunction/entity-communications-base@5.48.0
  - @memberjunction/communication-ms-graph@5.48.0
  - @memberjunction/communication-sendgrid@5.48.0
  - @memberjunction/content-autotagging@5.48.0
  - @memberjunction/doc-utils@5.48.0
  - @memberjunction/encryption@5.48.0
  - @memberjunction/external-data-sources@5.48.0
  - @memberjunction/external-data-source-mongodb@5.48.0
  - @memberjunction/external-data-source-mysql@5.48.0
  - @memberjunction/external-data-source-oracle@5.48.0
  - @memberjunction/external-data-source-postgres@5.48.0
  - @memberjunction/external-data-source-snowflake@5.48.0
  - @memberjunction/integration-actions@5.48.0
  - @memberjunction/integration-connectors@5.48.0
  - @memberjunction/integration-engine@5.48.0
  - @memberjunction/data-context-server@5.48.0
  - @memberjunction/queue@5.48.0
  - @memberjunction/storage@5.48.0
  - @memberjunction/messaging-adapters@5.48.0
  - @memberjunction/react-linter@5.48.0
  - @memberjunction/record-comparison@5.48.0
  - @memberjunction/record-set-processor@5.48.0
  - @memberjunction/scheduling-actions@5.48.0
  - @memberjunction/scheduling-engine-base@5.48.0
  - @memberjunction/scheduling-engine@5.48.0
  - @memberjunction/search-engine@5.48.0
  - @memberjunction/server-extensions-core@5.48.0
  - @memberjunction/templates@5.48.0
  - @memberjunction/testing-engine@5.48.0
  - @memberjunction/esignature@5.48.0
  - @memberjunction/geo-core@5.48.0
  - @memberjunction/ai-anthropic@5.48.0
  - @memberjunction/ai-assemblyai@5.48.0
  - @memberjunction/ai-azure@5.48.0
  - @memberjunction/ai-bedrock@5.48.0
  - @memberjunction/ai-betty-bot@5.48.0
  - @memberjunction/ai-blackforestlabs@5.48.0
  - @memberjunction/ai-cerebras@5.48.0
  - @memberjunction/ai-cohere@5.48.0
  - @memberjunction/ai-elevenlabs@5.48.0
  - @memberjunction/ai-fireworks@5.48.0
  - @memberjunction/ai-gemini@5.48.0
  - @memberjunction/ai-groq@5.48.0
  - @memberjunction/ai-heygen@5.48.0
  - @memberjunction/ai-inception@5.48.0
  - @memberjunction/ai-inworld@5.48.0
  - @memberjunction/ai-lmstudio@5.48.0
  - @memberjunction/ai-llamacpp@5.48.0
  - @memberjunction/ai-local-embeddings@5.48.0
  - @memberjunction/ai-minimax@5.48.0
  - @memberjunction/ai-mistral@5.48.0
  - @memberjunction/ai-ollama@5.48.0
  - @memberjunction/ai-openai@5.48.0
  - @memberjunction/ai-openrouter@5.48.0
  - @memberjunction/ai-vertex@5.48.0
  - @memberjunction/ai-zhipu@5.48.0
  - @memberjunction/ai-xai@5.48.0
  - @memberjunction/ai-provider-bundle@5.48.0
  - @memberjunction/esignature-docusign@5.48.0
  - @memberjunction/esignature-dropboxsign@5.48.0
  - @memberjunction/esignature-pandadoc@5.48.0

## 5.47.0

### Patch Changes

- Updated dependencies [b216f2b]
- Updated dependencies [92ecbf8]
- Updated dependencies [f4dce92]
- Updated dependencies [46a06ac]
  - @memberjunction/core@5.47.0
  - @memberjunction/codegen-lib@5.47.0
  - @memberjunction/predictive-studio@5.47.0
  - @memberjunction/ai-agent-manager@5.47.0
  - @memberjunction/ai-agents@5.47.0
  - @memberjunction/ai-engine-base@5.47.0
  - @memberjunction/ai-core-plus@5.47.0
  - @memberjunction/database-designer-actions@5.47.0
  - @memberjunction/database-designer-core@5.47.0
  - @memberjunction/ai-form-builder@5.47.0
  - @memberjunction/tag-engine-base@5.47.0
  - @memberjunction/computer-use-engine@5.47.0
  - @memberjunction/ai-prompts@5.47.0
  - @memberjunction/ai-recommendations-rex@5.47.0
  - @memberjunction/ai-bridge-livekit@5.47.0
  - @memberjunction/ai-bridge-ringcentral@5.47.0
  - @memberjunction/ai-bridge-teams@5.47.0
  - @memberjunction/ai-bridge-twilio@5.47.0
  - @memberjunction/ai-bridge-vonage@5.47.0
  - @memberjunction/ai-bridge-server@5.47.0
  - @memberjunction/remote-browser-selfhost@5.47.0
  - @memberjunction/remote-browser-server@5.47.0
  - @memberjunction/ai-reranker@5.47.0
  - @memberjunction/ai-vector-dupe@5.47.0
  - @memberjunction/ai-vectors-memory@5.47.0
  - @memberjunction/ai-vectors-pinecone@5.47.0
  - @memberjunction/ai-vectors-qdrant@5.47.0
  - @memberjunction/ai-vectors-sqlserver@5.47.0
  - @memberjunction/ai-vectors-pgvector@5.47.0
  - @memberjunction/actions-apollo@5.47.0
  - @memberjunction/actions-base@5.47.0
  - @memberjunction/actions-bizapps-accounting@5.47.0
  - @memberjunction/actions-bizapps-crm@5.47.0
  - @memberjunction/actions-bizapps-formbuilders@5.47.0
  - @memberjunction/actions-bizapps-lms@5.47.0
  - @memberjunction/actions-bizapps-social@5.47.0
  - @memberjunction/actions-content-autotag@5.47.0
  - @memberjunction/core-actions@5.47.0
  - @memberjunction/actions@5.47.0
  - @memberjunction/action-runtime-host@5.47.0
  - @memberjunction/archiving-action@5.47.0
  - @memberjunction/archiving-engine@5.47.0
  - @memberjunction/auth-providers@5.47.0
  - @memberjunction/communication-types@5.47.0
  - @memberjunction/entity-communications-base@5.47.0
  - @memberjunction/communication-ms-graph@5.47.0
  - @memberjunction/communication-sendgrid@5.47.0
  - @memberjunction/content-autotagging@5.47.0
  - @memberjunction/doc-utils@5.47.0
  - @memberjunction/encryption@5.47.0
  - @memberjunction/external-data-sources@5.47.0
  - @memberjunction/external-data-source-mongodb@5.47.0
  - @memberjunction/external-data-source-mysql@5.47.0
  - @memberjunction/external-data-source-oracle@5.47.0
  - @memberjunction/external-data-source-postgres@5.47.0
  - @memberjunction/external-data-source-sqlserver@5.47.0
  - @memberjunction/external-data-source-snowflake@5.47.0
  - @memberjunction/integration-actions@5.47.0
  - @memberjunction/integration-connectors@5.47.0
  - @memberjunction/integration-engine@5.47.0
  - @memberjunction/core-entities@5.47.0
  - @memberjunction/core-entities-server@5.47.0
  - @memberjunction/data-context-server@5.47.0
  - @memberjunction/queue@5.47.0
  - @memberjunction/server@5.47.0
  - @memberjunction/storage@5.47.0
  - @memberjunction/messaging-adapters@5.47.0
  - @memberjunction/react-linter@5.47.0
  - @memberjunction/record-comparison@5.47.0
  - @memberjunction/record-set-processor@5.47.0
  - @memberjunction/scheduling-actions@5.47.0
  - @memberjunction/scheduling-engine-base@5.47.0
  - @memberjunction/scheduling-engine@5.47.0
  - @memberjunction/search-engine@5.47.0
  - @memberjunction/server-extensions-core@5.47.0
  - @memberjunction/templates@5.47.0
  - @memberjunction/testing-engine@5.47.0
  - @memberjunction/esignature@5.47.0
  - @memberjunction/geo-core@5.47.0
  - @memberjunction/ai-provider-bundle@5.47.0
  - @memberjunction/esignature-docusign@5.47.0
  - @memberjunction/esignature-dropboxsign@5.47.0
  - @memberjunction/esignature-pandadoc@5.47.0
  - @memberjunction/ai-anthropic@5.47.0
  - @memberjunction/ai-assemblyai@5.47.0
  - @memberjunction/ai-azure@5.47.0
  - @memberjunction/ai-bedrock@5.47.0
  - @memberjunction/ai-betty-bot@5.47.0
  - @memberjunction/ai-blackforestlabs@5.47.0
  - @memberjunction/ai-cerebras@5.47.0
  - @memberjunction/ai-cohere@5.47.0
  - @memberjunction/ai-elevenlabs@5.47.0
  - @memberjunction/ai-fireworks@5.47.0
  - @memberjunction/ai-gemini@5.47.0
  - @memberjunction/ai-groq@5.47.0
  - @memberjunction/ai-heygen@5.47.0
  - @memberjunction/ai-inception@5.47.0
  - @memberjunction/ai-inworld@5.47.0
  - @memberjunction/ai-lmstudio@5.47.0
  - @memberjunction/ai-llamacpp@5.47.0
  - @memberjunction/ai-local-embeddings@5.47.0
  - @memberjunction/ai-minimax@5.47.0
  - @memberjunction/ai-mistral@5.47.0
  - @memberjunction/ai-ollama@5.47.0
  - @memberjunction/ai-openai@5.47.0
  - @memberjunction/ai-openrouter@5.47.0
  - @memberjunction/ai-vertex@5.47.0
  - @memberjunction/ai-zhipu@5.47.0
  - @memberjunction/ai-xai@5.47.0

## 5.46.0

### Patch Changes

- Updated dependencies [d526470]
- Updated dependencies [84fa44c]
- Updated dependencies [33741fc]
- Updated dependencies [ef3e802]
  - @memberjunction/server@5.46.0
  - @memberjunction/core@5.46.0
  - @memberjunction/core-entities@5.46.0
  - @memberjunction/ai-engine-base@5.46.0
  - @memberjunction/ai-agents@5.46.0
  - @memberjunction/ai-prompts@5.46.0
  - @memberjunction/ai-agent-manager@5.46.0
  - @memberjunction/ai-core-plus@5.46.0
  - @memberjunction/database-designer-actions@5.46.0
  - @memberjunction/database-designer-core@5.46.0
  - @memberjunction/ai-form-builder@5.46.0
  - @memberjunction/tag-engine-base@5.46.0
  - @memberjunction/computer-use-engine@5.46.0
  - @memberjunction/predictive-studio@5.46.0
  - @memberjunction/ai-recommendations-rex@5.46.0
  - @memberjunction/ai-bridge-livekit@5.46.0
  - @memberjunction/ai-bridge-ringcentral@5.46.0
  - @memberjunction/ai-bridge-teams@5.46.0
  - @memberjunction/ai-bridge-twilio@5.46.0
  - @memberjunction/ai-bridge-vonage@5.46.0
  - @memberjunction/ai-bridge-server@5.46.0
  - @memberjunction/remote-browser-selfhost@5.46.0
  - @memberjunction/remote-browser-server@5.46.0
  - @memberjunction/ai-reranker@5.46.0
  - @memberjunction/ai-vector-dupe@5.46.0
  - @memberjunction/ai-vectors-memory@5.46.0
  - @memberjunction/ai-vectors-pinecone@5.46.0
  - @memberjunction/ai-vectors-qdrant@5.46.0
  - @memberjunction/ai-vectors-sqlserver@5.46.0
  - @memberjunction/ai-vectors-pgvector@5.46.0
  - @memberjunction/actions-apollo@5.46.0
  - @memberjunction/actions-base@5.46.0
  - @memberjunction/actions-bizapps-accounting@5.46.0
  - @memberjunction/actions-bizapps-crm@5.46.0
  - @memberjunction/actions-bizapps-formbuilders@5.46.0
  - @memberjunction/actions-bizapps-lms@5.46.0
  - @memberjunction/actions-bizapps-social@5.46.0
  - @memberjunction/actions-content-autotag@5.46.0
  - @memberjunction/core-actions@5.46.0
  - @memberjunction/actions@5.46.0
  - @memberjunction/action-runtime-host@5.46.0
  - @memberjunction/archiving-action@5.46.0
  - @memberjunction/archiving-engine@5.46.0
  - @memberjunction/auth-providers@5.46.0
  - @memberjunction/codegen-lib@5.46.0
  - @memberjunction/communication-types@5.46.0
  - @memberjunction/entity-communications-base@5.46.0
  - @memberjunction/communication-ms-graph@5.46.0
  - @memberjunction/communication-sendgrid@5.46.0
  - @memberjunction/content-autotagging@5.46.0
  - @memberjunction/doc-utils@5.46.0
  - @memberjunction/encryption@5.46.0
  - @memberjunction/external-data-sources@5.46.0
  - @memberjunction/external-data-source-mongodb@5.46.0
  - @memberjunction/external-data-source-mysql@5.46.0
  - @memberjunction/external-data-source-oracle@5.46.0
  - @memberjunction/external-data-source-postgres@5.46.0
  - @memberjunction/external-data-source-sqlserver@5.46.0
  - @memberjunction/external-data-source-snowflake@5.46.0
  - @memberjunction/integration-actions@5.46.0
  - @memberjunction/integration-connectors@5.46.0
  - @memberjunction/integration-engine@5.46.0
  - @memberjunction/core-entities-server@5.46.0
  - @memberjunction/data-context-server@5.46.0
  - @memberjunction/queue@5.46.0
  - @memberjunction/storage@5.46.0
  - @memberjunction/messaging-adapters@5.46.0
  - @memberjunction/react-linter@5.46.0
  - @memberjunction/record-comparison@5.46.0
  - @memberjunction/record-set-processor@5.46.0
  - @memberjunction/scheduling-actions@5.46.0
  - @memberjunction/scheduling-engine-base@5.46.0
  - @memberjunction/scheduling-engine@5.46.0
  - @memberjunction/search-engine@5.46.0
  - @memberjunction/server-extensions-core@5.46.0
  - @memberjunction/templates@5.46.0
  - @memberjunction/testing-engine@5.46.0
  - @memberjunction/esignature@5.46.0
  - @memberjunction/geo-core@5.46.0
  - @memberjunction/ai-provider-bundle@5.46.0
  - @memberjunction/esignature-docusign@5.46.0
  - @memberjunction/esignature-dropboxsign@5.46.0
  - @memberjunction/esignature-pandadoc@5.46.0
  - @memberjunction/ai-anthropic@5.46.0
  - @memberjunction/ai-assemblyai@5.46.0
  - @memberjunction/ai-azure@5.46.0
  - @memberjunction/ai-bedrock@5.46.0
  - @memberjunction/ai-betty-bot@5.46.0
  - @memberjunction/ai-blackforestlabs@5.46.0
  - @memberjunction/ai-cerebras@5.46.0
  - @memberjunction/ai-cohere@5.46.0
  - @memberjunction/ai-elevenlabs@5.46.0
  - @memberjunction/ai-fireworks@5.46.0
  - @memberjunction/ai-gemini@5.46.0
  - @memberjunction/ai-groq@5.46.0
  - @memberjunction/ai-heygen@5.46.0
  - @memberjunction/ai-inception@5.46.0
  - @memberjunction/ai-inworld@5.46.0
  - @memberjunction/ai-lmstudio@5.46.0
  - @memberjunction/ai-llamacpp@5.46.0
  - @memberjunction/ai-local-embeddings@5.46.0
  - @memberjunction/ai-minimax@5.46.0
  - @memberjunction/ai-mistral@5.46.0
  - @memberjunction/ai-ollama@5.46.0
  - @memberjunction/ai-openai@5.46.0
  - @memberjunction/ai-openrouter@5.46.0
  - @memberjunction/ai-vertex@5.46.0
  - @memberjunction/ai-zhipu@5.46.0
  - @memberjunction/ai-xai@5.46.0

## 5.45.1

### Patch Changes

- Updated dependencies [572d219]
- Updated dependencies [00e573c]
- Updated dependencies [1740db3]
- Updated dependencies [108a1d3]
- Updated dependencies [aedfe44]
  - @memberjunction/ai-core-plus@5.45.1
  - @memberjunction/server@5.45.1
  - @memberjunction/external-data-sources@5.45.1
  - @memberjunction/external-data-source-sqlserver@5.45.1
  - @memberjunction/external-data-source-mongodb@5.45.1
  - @memberjunction/external-data-source-oracle@5.45.1
  - @memberjunction/external-data-source-postgres@5.45.1
  - @memberjunction/external-data-source-mysql@5.45.1
  - @memberjunction/external-data-source-snowflake@5.45.1
  - @memberjunction/integration-connectors@5.45.1
  - @memberjunction/ai-agent-manager@5.45.1
  - @memberjunction/ai-agents@5.45.1
  - @memberjunction/ai-engine-base@5.45.1
  - @memberjunction/database-designer-core@5.45.1
  - @memberjunction/ai-form-builder@5.45.1
  - @memberjunction/computer-use-engine@5.45.1
  - @memberjunction/predictive-studio@5.45.1
  - @memberjunction/ai-prompts@5.45.1
  - @memberjunction/ai-reranker@5.45.1
  - @memberjunction/ai-vector-dupe@5.45.1
  - @memberjunction/core-actions@5.45.1
  - @memberjunction/action-runtime-host@5.45.1
  - @memberjunction/codegen-lib@5.45.1
  - @memberjunction/content-autotagging@5.45.1
  - @memberjunction/core-entities-server@5.45.1
  - @memberjunction/messaging-adapters@5.45.1
  - @memberjunction/record-set-processor@5.45.1
  - @memberjunction/scheduling-engine@5.45.1
  - @memberjunction/templates@5.45.1
  - @memberjunction/testing-engine@5.45.1
  - @memberjunction/database-designer-actions@5.45.1
  - @memberjunction/ai-vectors-pinecone@5.45.1
  - @memberjunction/communication-ms-graph@5.45.1
  - @memberjunction/queue@5.45.1
  - @memberjunction/search-engine@5.45.1
  - @memberjunction/actions-content-autotag@5.45.1
  - @memberjunction/ai-provider-bundle@5.45.1
  - @memberjunction/react-linter@5.45.1
  - @memberjunction/tag-engine-base@5.45.1
  - @memberjunction/ai-anthropic@5.45.1
  - @memberjunction/ai-assemblyai@5.45.1
  - @memberjunction/ai-azure@5.45.1
  - @memberjunction/ai-bedrock@5.45.1
  - @memberjunction/ai-betty-bot@5.45.1
  - @memberjunction/ai-blackforestlabs@5.45.1
  - @memberjunction/ai-cerebras@5.45.1
  - @memberjunction/ai-cohere@5.45.1
  - @memberjunction/ai-elevenlabs@5.45.1
  - @memberjunction/ai-fireworks@5.45.1
  - @memberjunction/ai-gemini@5.45.1
  - @memberjunction/ai-groq@5.45.1
  - @memberjunction/ai-heygen@5.45.1
  - @memberjunction/ai-inception@5.45.1
  - @memberjunction/ai-inworld@5.45.1
  - @memberjunction/ai-lmstudio@5.45.1
  - @memberjunction/ai-llamacpp@5.45.1
  - @memberjunction/ai-local-embeddings@5.45.1
  - @memberjunction/ai-minimax@5.45.1
  - @memberjunction/ai-mistral@5.45.1
  - @memberjunction/ai-ollama@5.45.1
  - @memberjunction/ai-openai@5.45.1
  - @memberjunction/ai-openrouter@5.45.1
  - @memberjunction/ai-recommendations-rex@5.45.1
  - @memberjunction/ai-vertex@5.45.1
  - @memberjunction/ai-zhipu@5.45.1
  - @memberjunction/ai-xai@5.45.1
  - @memberjunction/ai-bridge-livekit@5.45.1
  - @memberjunction/ai-bridge-ringcentral@5.45.1
  - @memberjunction/ai-bridge-teams@5.45.1
  - @memberjunction/ai-bridge-twilio@5.45.1
  - @memberjunction/ai-bridge-vonage@5.45.1
  - @memberjunction/ai-bridge-server@5.45.1
  - @memberjunction/remote-browser-selfhost@5.45.1
  - @memberjunction/remote-browser-server@5.45.1
  - @memberjunction/ai-vectors-memory@5.45.1
  - @memberjunction/ai-vectors-qdrant@5.45.1
  - @memberjunction/ai-vectors-sqlserver@5.45.1
  - @memberjunction/ai-vectors-pgvector@5.45.1
  - @memberjunction/actions-apollo@5.45.1
  - @memberjunction/actions-base@5.45.1
  - @memberjunction/actions-bizapps-accounting@5.45.1
  - @memberjunction/actions-bizapps-crm@5.45.1
  - @memberjunction/actions-bizapps-formbuilders@5.45.1
  - @memberjunction/actions-bizapps-lms@5.45.1
  - @memberjunction/actions-bizapps-social@5.45.1
  - @memberjunction/actions@5.45.1
  - @memberjunction/archiving-action@5.45.1
  - @memberjunction/archiving-engine@5.45.1
  - @memberjunction/auth-providers@5.45.1
  - @memberjunction/communication-types@5.45.1
  - @memberjunction/entity-communications-base@5.45.1
  - @memberjunction/communication-sendgrid@5.45.1
  - @memberjunction/doc-utils@5.45.1
  - @memberjunction/encryption@5.45.1
  - @memberjunction/integration-actions@5.45.1
  - @memberjunction/integration-engine@5.45.1
  - @memberjunction/core@5.45.1
  - @memberjunction/core-entities@5.45.1
  - @memberjunction/data-context-server@5.45.1
  - @memberjunction/storage@5.45.1
  - @memberjunction/record-comparison@5.45.1
  - @memberjunction/scheduling-actions@5.45.1
  - @memberjunction/scheduling-engine-base@5.45.1
  - @memberjunction/server-extensions-core@5.45.1
  - @memberjunction/esignature@5.45.1
  - @memberjunction/esignature-docusign@5.45.1
  - @memberjunction/esignature-dropboxsign@5.45.1
  - @memberjunction/esignature-pandadoc@5.45.1
  - @memberjunction/geo-core@5.45.1

## 5.45.0

### Minor Changes

- b2927f1: Omnibus fixes: (1) skill-granted sub-agent execution — resolveSubAgentByName now resolves from the same runtime-effective set the prompt offers and validation approves (skill activations / subAgentChanges), the resolved entity threads into child dispatch, and execution-time not-found retries are bounded by the shared validation-retry cap with a self-correcting available-sub-agents message (fixes an infinite delegation loop observed live on Research Agent → Infographic Agent); (2) RunView dedup/linger cache write-invalidation on entity events (@memberjunction/core); (3) regenerated class-registration manifests.

### Patch Changes

- 21e33fe: Move Skip to a client-side Open App and remove server-embedded agent; scope-gate query/view/search resolvers with API-key scope authorization; add credential-store fallback for component registry keys; support Open App in-process lifecycle hooks with interactive prompts.
- bc085e0: Add SQL Server, MySQL, and Oracle External Data Source drivers.

  Three new relational drivers, each registered via `@RegisterClass(BaseExternalDataSourceDriver, ...)` and structured like the reference PostgreSQL driver (per-`ExternalDataSource` connection pooling so a single driver instance holds any number of independent connections, secure-by-default transport, auth-retry self-heal, read-only):
  - **`@memberjunction/external-data-source-sqlserver`** (`SQLServerExternalDriver`, node-mssql) — T-SQL: bracket-quoted identifiers, `TOP` / `OFFSET..FETCH` paging, `@named` parameters, `INFORMATION_SCHEMA` + `sys.*` introspection of tables/views/columns/primary keys and foreign keys.
  - **`@memberjunction/external-data-source-mysql`** (`MySQLExternalDriver`, mysql2) — backtick-quoted identifiers, `LIMIT/OFFSET` paging, `?` positional parameters, `INFORMATION_SCHEMA` introspection including foreign keys (referenced table/column read directly from `KEY_COLUMN_USAGE`).
  - **`@memberjunction/external-data-source-oracle`** (`OracleExternalDriver`, node-oracledb in **Thin mode** — no Instant Client required) — double-quoted identifiers, `OFFSET..FETCH` paging, `:named` bind parameters, and `ALL_*` catalog introspection (tables/views/columns/primary keys/foreign keys).

  All three introspect **foreign keys** (composite-key aware) into the schema contract's `Relationships`. Each seeds an `ExternalDataSourceType` row (`metadata/external-data-source-types`) and is registered in the server-bootstrap class manifest. Each ships unit tests (SQL building, FK grouping, and — for MySQL, whose pool is lazy — per-source connection caching) plus an opt-in live integration suite (`RUN_SQLSERVER_INTEGRATION` / `RUN_MYSQL_INTEGRATION` / `RUN_ORACLE_INTEGRATION`) that self-seeds a customers/orders/view fixture (with a FK) and exercises connect, read, projection, filtered paging, view reads, single-record load, parameterized native joins, full introspection, and clean error handling — verified live against SQL Server, MySQL, and Oracle respectively.

- Updated dependencies [45d121b]
- Updated dependencies [21e33fe]
- Updated dependencies [b7cf50f]
- Updated dependencies [19ec4b0]
- Updated dependencies [bc085e0]
- Updated dependencies [f4f11fa]
- Updated dependencies [e370816]
- Updated dependencies [e370816]
- Updated dependencies [f99cbc1]
- Updated dependencies [11d5b4e]
- Updated dependencies [fbee64c]
- Updated dependencies [81a8aa2]
- Updated dependencies [82ca89b]
- Updated dependencies [b2927f1]
- Updated dependencies [b18fcd0]
- Updated dependencies [6125dcd]
- Updated dependencies [ad9f4a3]
- Updated dependencies [c1f2d3d]
- Updated dependencies [0b1e009]
- Updated dependencies [d461df0]
  - @memberjunction/core@5.45.0
  - @memberjunction/server@5.45.0
  - @memberjunction/core-entities-server@5.45.0
  - @memberjunction/external-data-sources@5.45.0
  - @memberjunction/codegen-lib@5.45.0
  - @memberjunction/ai-agents@5.45.0
  - @memberjunction/external-data-source-sqlserver@5.45.0
  - @memberjunction/external-data-source-mysql@5.45.0
  - @memberjunction/external-data-source-oracle@5.45.0
  - @memberjunction/external-data-source-postgres@5.45.0
  - @memberjunction/external-data-source-snowflake@5.45.0
  - @memberjunction/external-data-source-mongodb@5.45.0
  - @memberjunction/core-entities@5.45.0
  - @memberjunction/integration-engine@5.45.0
  - @memberjunction/ai-engine-base@5.45.0
  - @memberjunction/ai-core-plus@5.45.0
  - @memberjunction/scheduling-engine@5.45.0
  - @memberjunction/scheduling-engine-base@5.45.0
  - @memberjunction/ai-agent-manager@5.45.0
  - @memberjunction/database-designer-actions@5.45.0
  - @memberjunction/database-designer-core@5.45.0
  - @memberjunction/ai-form-builder@5.45.0
  - @memberjunction/tag-engine-base@5.45.0
  - @memberjunction/computer-use-engine@5.45.0
  - @memberjunction/predictive-studio@5.45.0
  - @memberjunction/ai-prompts@5.45.0
  - @memberjunction/ai-recommendations-rex@5.45.0
  - @memberjunction/ai-bridge-livekit@5.45.0
  - @memberjunction/ai-bridge-ringcentral@5.45.0
  - @memberjunction/ai-bridge-teams@5.45.0
  - @memberjunction/ai-bridge-twilio@5.45.0
  - @memberjunction/ai-bridge-vonage@5.45.0
  - @memberjunction/ai-bridge-server@5.45.0
  - @memberjunction/remote-browser-selfhost@5.45.0
  - @memberjunction/remote-browser-server@5.45.0
  - @memberjunction/ai-reranker@5.45.0
  - @memberjunction/ai-vector-dupe@5.45.0
  - @memberjunction/ai-vectors-memory@5.45.0
  - @memberjunction/ai-vectors-pinecone@5.45.0
  - @memberjunction/ai-vectors-qdrant@5.45.0
  - @memberjunction/ai-vectors-sqlserver@5.45.0
  - @memberjunction/ai-vectors-pgvector@5.45.0
  - @memberjunction/actions-apollo@5.45.0
  - @memberjunction/actions-base@5.45.0
  - @memberjunction/actions-bizapps-accounting@5.45.0
  - @memberjunction/actions-bizapps-crm@5.45.0
  - @memberjunction/actions-bizapps-formbuilders@5.45.0
  - @memberjunction/actions-bizapps-lms@5.45.0
  - @memberjunction/actions-bizapps-social@5.45.0
  - @memberjunction/actions-content-autotag@5.45.0
  - @memberjunction/core-actions@5.45.0
  - @memberjunction/actions@5.45.0
  - @memberjunction/action-runtime-host@5.45.0
  - @memberjunction/archiving-action@5.45.0
  - @memberjunction/archiving-engine@5.45.0
  - @memberjunction/auth-providers@5.45.0
  - @memberjunction/communication-types@5.45.0
  - @memberjunction/entity-communications-base@5.45.0
  - @memberjunction/communication-ms-graph@5.45.0
  - @memberjunction/communication-sendgrid@5.45.0
  - @memberjunction/content-autotagging@5.45.0
  - @memberjunction/doc-utils@5.45.0
  - @memberjunction/encryption@5.45.0
  - @memberjunction/integration-actions@5.45.0
  - @memberjunction/integration-connectors@5.45.0
  - @memberjunction/data-context-server@5.45.0
  - @memberjunction/queue@5.45.0
  - @memberjunction/storage@5.45.0
  - @memberjunction/messaging-adapters@5.45.0
  - @memberjunction/react-linter@5.45.0
  - @memberjunction/record-comparison@5.45.0
  - @memberjunction/record-set-processor@5.45.0
  - @memberjunction/scheduling-actions@5.45.0
  - @memberjunction/search-engine@5.45.0
  - @memberjunction/server-extensions-core@5.45.0
  - @memberjunction/templates@5.45.0
  - @memberjunction/testing-engine@5.45.0
  - @memberjunction/esignature@5.45.0
  - @memberjunction/geo-core@5.45.0
  - @memberjunction/ai-anthropic@5.45.0
  - @memberjunction/ai-assemblyai@5.45.0
  - @memberjunction/ai-azure@5.45.0
  - @memberjunction/ai-bedrock@5.45.0
  - @memberjunction/ai-betty-bot@5.45.0
  - @memberjunction/ai-blackforestlabs@5.45.0
  - @memberjunction/ai-cerebras@5.45.0
  - @memberjunction/ai-cohere@5.45.0
  - @memberjunction/ai-elevenlabs@5.45.0
  - @memberjunction/ai-fireworks@5.45.0
  - @memberjunction/ai-gemini@5.45.0
  - @memberjunction/ai-groq@5.45.0
  - @memberjunction/ai-heygen@5.45.0
  - @memberjunction/ai-inception@5.45.0
  - @memberjunction/ai-inworld@5.45.0
  - @memberjunction/ai-lmstudio@5.45.0
  - @memberjunction/ai-llamacpp@5.45.0
  - @memberjunction/ai-local-embeddings@5.45.0
  - @memberjunction/ai-minimax@5.45.0
  - @memberjunction/ai-mistral@5.45.0
  - @memberjunction/ai-ollama@5.45.0
  - @memberjunction/ai-openai@5.45.0
  - @memberjunction/ai-openrouter@5.45.0
  - @memberjunction/ai-vertex@5.45.0
  - @memberjunction/ai-zhipu@5.45.0
  - @memberjunction/ai-xai@5.45.0
  - @memberjunction/esignature-docusign@5.45.0
  - @memberjunction/esignature-dropboxsign@5.45.0
  - @memberjunction/esignature-pandadoc@5.45.0
  - @memberjunction/ai-provider-bundle@5.45.0

## 5.44.0

### Minor Changes

- 6f74b17: Add an LLM/agentic reasoning pass on top of the embedding/vector duplicate-detection pipeline — "vectors filter, reasoning validates". A small/fast LLM judges high-probability vector candidates (Merge / NotDuplicate / Uncertain) to shrink the human-review set, strengthening or weakening the vector score rather than replacing it. Adds a dual-provider reasoning seam (Prompt/Agent), per-entity gating (EnableLLMReasoning, ReasoningThreshold, AutomationLevel), per-candidate verdict/audit columns, the new @memberjunction/record-comparison engine + resolver/client, and an in-place reasoning UI in the duplicates dashboard. Fully back-compat: EnableLLMReasoning defaults to 0, leaving the vector-only path byte-for-byte unchanged.

### Patch Changes

- 89ea055: feat(ai): SupportsBatchEmbeddings + safe default EmbedTexts on BaseEmbeddings; rename GeminiEmbedding2 → GeminiEmbedding

  `BaseEmbeddings.EmbedTexts` is now a concrete dispatcher on a new `SupportsBatchEmbeddings` getter (default `false`): providers with a native batch endpoint return `true` and implement `embedBatch()`; everyone else inherits a safe per-text fallback (`embedPerText` — bounded concurrency, per-text retry-with-backoff, a hard 1:1 count guard, and a graceful empty-on-failure contract) that can never silently collapse a batch into fewer/blended vectors. A provider that claims batch support but doesn't implement `embedBatch()` throws, keeping the flag and the implementation honest.

  Per-text embedding on the fallback path (and in Gemini's own `EmbedTexts`) now retries transient failures with bounded exponential backoff before giving up, so one transient 429/500 among N texts no longer degrades the whole batch — addressing the failure-rate-scales-with-N concern from review.

  The OpenAI, Azure, Cohere, and Mistral embedding providers declare `SupportsBatchEmbeddings = true` and move their array call into `embedBatch()`. This generalizes the `GeminiEmbedding2` batch-collapse fix to the whole embedding layer and prevents the class of bug for any future provider that only implements single-text `EmbedText`.

  Also renames the `GeminiEmbedding2` class (and its `@RegisterClass` key / `DriverClass`) to `GeminiEmbedding` — the class outlives any single model version. The `DriverClass` change is carried by the AI-models metadata (`metadata/ai-models/.ai-models.json`) and the regenerated class-registration manifests in the bootstrap packages; no hand-written migration.

- Updated dependencies [eb38a42]
- Updated dependencies [3633fbb]
- Updated dependencies [d88568e]
- Updated dependencies [1367fbb]
- Updated dependencies [5396d90]
- Updated dependencies [91842c3]
- Updated dependencies [89ea055]
- Updated dependencies [7279819]
- Updated dependencies [a7c1f2f]
- Updated dependencies [d44e430]
- Updated dependencies [e315b2f]
- Updated dependencies [6f74b17]
- Updated dependencies [18b5bf0]
- Updated dependencies [04f7863]
- Updated dependencies [be5ab50]
- Updated dependencies [aa9102d]
- Updated dependencies [2f926df]
- Updated dependencies [00997ee]
- Updated dependencies [863a10d]
- Updated dependencies [2f9b863]
  - @memberjunction/ai-agents@5.44.0
  - @memberjunction/ai-engine-base@5.44.0
  - @memberjunction/ai-core-plus@5.44.0
  - @memberjunction/core-entities@5.44.0
  - @memberjunction/server@5.44.0
  - @memberjunction/core-entities-server@5.44.0
  - @memberjunction/core@5.44.0
  - @memberjunction/ai-openai@5.44.0
  - @memberjunction/ai-azure@5.44.0
  - @memberjunction/ai-cohere@5.44.0
  - @memberjunction/ai-mistral@5.44.0
  - @memberjunction/ai-gemini@5.44.0
  - @memberjunction/codegen-lib@5.44.0
  - @memberjunction/ai-vector-dupe@5.44.0
  - @memberjunction/ai-vectors-memory@5.44.0
  - @memberjunction/record-comparison@5.44.0
  - @memberjunction/predictive-studio@5.44.0
  - @memberjunction/storage@5.44.0
  - @memberjunction/esignature@5.44.0
  - @memberjunction/auth-providers@5.44.0
  - @memberjunction/ai-agent-manager@5.44.0
  - @memberjunction/database-designer-core@5.44.0
  - @memberjunction/ai-form-builder@5.44.0
  - @memberjunction/core-actions@5.44.0
  - @memberjunction/action-runtime-host@5.44.0
  - @memberjunction/messaging-adapters@5.44.0
  - @memberjunction/record-set-processor@5.44.0
  - @memberjunction/scheduling-engine@5.44.0
  - @memberjunction/testing-engine@5.44.0
  - @memberjunction/ai-prompts@5.44.0
  - @memberjunction/computer-use-engine@5.44.0
  - @memberjunction/ai-reranker@5.44.0
  - @memberjunction/content-autotagging@5.44.0
  - @memberjunction/templates@5.44.0
  - @memberjunction/ai-vectors-pinecone@5.44.0
  - @memberjunction/communication-ms-graph@5.44.0
  - @memberjunction/queue@5.44.0
  - @memberjunction/search-engine@5.44.0
  - @memberjunction/database-designer-actions@5.44.0
  - @memberjunction/tag-engine-base@5.44.0
  - @memberjunction/ai-recommendations-rex@5.44.0
  - @memberjunction/ai-bridge-livekit@5.44.0
  - @memberjunction/ai-bridge-server@5.44.0
  - @memberjunction/remote-browser-server@5.44.0
  - @memberjunction/actions-apollo@5.44.0
  - @memberjunction/actions-base@5.44.0
  - @memberjunction/actions-bizapps-accounting@5.44.0
  - @memberjunction/actions-bizapps-crm@5.44.0
  - @memberjunction/actions-bizapps-formbuilders@5.44.0
  - @memberjunction/actions-bizapps-lms@5.44.0
  - @memberjunction/actions-bizapps-social@5.44.0
  - @memberjunction/actions-content-autotag@5.44.0
  - @memberjunction/actions@5.44.0
  - @memberjunction/archiving-engine@5.44.0
  - @memberjunction/communication-types@5.44.0
  - @memberjunction/entity-communications-base@5.44.0
  - @memberjunction/communication-sendgrid@5.44.0
  - @memberjunction/doc-utils@5.44.0
  - @memberjunction/encryption@5.44.0
  - @memberjunction/integration-actions@5.44.0
  - @memberjunction/integration-connectors@5.44.0
  - @memberjunction/integration-engine@5.44.0
  - @memberjunction/react-linter@5.44.0
  - @memberjunction/scheduling-actions@5.44.0
  - @memberjunction/scheduling-engine-base@5.44.0
  - @memberjunction/geo-core@5.44.0
  - @memberjunction/remote-browser-selfhost@5.44.0
  - @memberjunction/ai-vectors-qdrant@5.44.0
  - @memberjunction/ai-vectors-sqlserver@5.44.0
  - @memberjunction/ai-vectors-pgvector@5.44.0
  - @memberjunction/archiving-action@5.44.0
  - @memberjunction/data-context-server@5.44.0
  - @memberjunction/server-extensions-core@5.44.0
  - @memberjunction/ai-anthropic@5.44.0
  - @memberjunction/ai-assemblyai@5.44.0
  - @memberjunction/ai-bedrock@5.44.0
  - @memberjunction/ai-betty-bot@5.44.0
  - @memberjunction/ai-blackforestlabs@5.44.0
  - @memberjunction/ai-cerebras@5.44.0
  - @memberjunction/ai-elevenlabs@5.44.0
  - @memberjunction/ai-fireworks@5.44.0
  - @memberjunction/ai-groq@5.44.0
  - @memberjunction/ai-heygen@5.44.0
  - @memberjunction/ai-inception@5.44.0
  - @memberjunction/ai-inworld@5.44.0
  - @memberjunction/ai-lmstudio@5.44.0
  - @memberjunction/ai-llamacpp@5.44.0
  - @memberjunction/ai-local-embeddings@5.44.0
  - @memberjunction/ai-minimax@5.44.0
  - @memberjunction/ai-ollama@5.44.0
  - @memberjunction/ai-openrouter@5.44.0
  - @memberjunction/ai-vertex@5.44.0
  - @memberjunction/ai-zhipu@5.44.0
  - @memberjunction/ai-xai@5.44.0
  - @memberjunction/esignature-docusign@5.44.0
  - @memberjunction/esignature-dropboxsign@5.44.0
  - @memberjunction/esignature-pandadoc@5.44.0
  - @memberjunction/ai-provider-bundle@5.44.0

## 5.43.0

### Patch Changes

- Updated dependencies [40eb4e0]
- Updated dependencies [d94275b]
- Updated dependencies [fe89e68]
- Updated dependencies [aa21fef]
- Updated dependencies [9f6aa87]
- Updated dependencies [b98366b]
- Updated dependencies [9200b13]
- Updated dependencies [a975e3d]
- Updated dependencies [ad8d8f1]
- Updated dependencies [a4cdfb0]
  - @memberjunction/core@5.43.0
  - @memberjunction/codegen-lib@5.43.0
  - @memberjunction/ai-agents@5.43.0
  - @memberjunction/ai-core-plus@5.43.0
  - @memberjunction/actions@5.43.0
  - @memberjunction/record-set-processor@5.43.0
  - @memberjunction/ai-prompts@5.43.0
  - @memberjunction/ai-bridge-server@5.43.0
  - @memberjunction/ai-gemini@5.43.0
  - @memberjunction/ai-openai@5.43.0
  - @memberjunction/server@5.43.0
  - @memberjunction/integration-engine@5.43.0
  - @memberjunction/core-entities@5.43.0
  - @memberjunction/react-linter@5.43.0
  - @memberjunction/ai-agent-manager@5.43.0
  - @memberjunction/ai-engine-base@5.43.0
  - @memberjunction/database-designer-actions@5.43.0
  - @memberjunction/database-designer-core@5.43.0
  - @memberjunction/ai-form-builder@5.43.0
  - @memberjunction/tag-engine-base@5.43.0
  - @memberjunction/computer-use-engine@5.43.0
  - @memberjunction/ai-recommendations-rex@5.43.0
  - @memberjunction/ai-bridge-livekit@5.43.0
  - @memberjunction/remote-browser-selfhost@5.43.0
  - @memberjunction/remote-browser-server@5.43.0
  - @memberjunction/ai-reranker@5.43.0
  - @memberjunction/ai-vectors-memory@5.43.0
  - @memberjunction/ai-vectors-pinecone@5.43.0
  - @memberjunction/ai-vectors-qdrant@5.43.0
  - @memberjunction/ai-vectors-sqlserver@5.43.0
  - @memberjunction/ai-vectors-pgvector@5.43.0
  - @memberjunction/actions-apollo@5.43.0
  - @memberjunction/actions-base@5.43.0
  - @memberjunction/actions-bizapps-accounting@5.43.0
  - @memberjunction/actions-bizapps-crm@5.43.0
  - @memberjunction/actions-bizapps-formbuilders@5.43.0
  - @memberjunction/actions-bizapps-lms@5.43.0
  - @memberjunction/actions-bizapps-social@5.43.0
  - @memberjunction/actions-content-autotag@5.43.0
  - @memberjunction/core-actions@5.43.0
  - @memberjunction/action-runtime-host@5.43.0
  - @memberjunction/archiving-action@5.43.0
  - @memberjunction/archiving-engine@5.43.0
  - @memberjunction/auth-providers@5.43.0
  - @memberjunction/communication-types@5.43.0
  - @memberjunction/entity-communications-base@5.43.0
  - @memberjunction/communication-ms-graph@5.43.0
  - @memberjunction/communication-sendgrid@5.43.0
  - @memberjunction/content-autotagging@5.43.0
  - @memberjunction/doc-utils@5.43.0
  - @memberjunction/encryption@5.43.0
  - @memberjunction/integration-actions@5.43.0
  - @memberjunction/integration-connectors@5.43.0
  - @memberjunction/core-entities-server@5.43.0
  - @memberjunction/data-context-server@5.43.0
  - @memberjunction/queue@5.43.0
  - @memberjunction/storage@5.43.0
  - @memberjunction/messaging-adapters@5.43.0
  - @memberjunction/scheduling-actions@5.43.0
  - @memberjunction/scheduling-engine-base@5.43.0
  - @memberjunction/scheduling-engine@5.43.0
  - @memberjunction/search-engine@5.43.0
  - @memberjunction/server-extensions-core@5.43.0
  - @memberjunction/templates@5.43.0
  - @memberjunction/testing-engine@5.43.0
  - @memberjunction/esignature@5.43.0
  - @memberjunction/geo-core@5.43.0
  - @memberjunction/ai-anthropic@5.43.0
  - @memberjunction/ai-assemblyai@5.43.0
  - @memberjunction/ai-azure@5.43.0
  - @memberjunction/ai-bedrock@5.43.0
  - @memberjunction/ai-betty-bot@5.43.0
  - @memberjunction/ai-blackforestlabs@5.43.0
  - @memberjunction/ai-cerebras@5.43.0
  - @memberjunction/ai-cohere@5.43.0
  - @memberjunction/ai-elevenlabs@5.43.0
  - @memberjunction/ai-fireworks@5.43.0
  - @memberjunction/ai-groq@5.43.0
  - @memberjunction/ai-heygen@5.43.0
  - @memberjunction/ai-inception@5.43.0
  - @memberjunction/ai-inworld@5.43.0
  - @memberjunction/ai-lmstudio@5.43.0
  - @memberjunction/ai-llamacpp@5.43.0
  - @memberjunction/ai-local-embeddings@5.43.0
  - @memberjunction/ai-minimax@5.43.0
  - @memberjunction/ai-mistral@5.43.0
  - @memberjunction/ai-ollama@5.43.0
  - @memberjunction/ai-openrouter@5.43.0
  - @memberjunction/ai-vertex@5.43.0
  - @memberjunction/ai-zhipu@5.43.0
  - @memberjunction/ai-xai@5.43.0
  - @memberjunction/esignature-docusign@5.43.0
  - @memberjunction/esignature-dropboxsign@5.43.0
  - @memberjunction/esignature-pandadoc@5.43.0
  - @memberjunction/ai-provider-bundle@5.43.0

## 5.42.0

### Minor Changes

- 9b9b484: Field active-status enforcement relocation, plus the "Meet" app rename, quieter operational logging, and a telemetry suppression refinement.

  **Field active-status enforcement (`@memberjunction/core`, `@memberjunction/generic-database-provider`)**
  - Deprecated-field warnings and disabled-field exceptions are now enforced at the field-access boundary genuine code flows through — `BaseEntity.Get()`, `Set()`, and `SetMany()` (what the generated strongly-typed accessors call) — instead of on the low-level `EntityField.Value` accessor. This flips a leaky blocklist (assert on every `.Value` touch, then suppress at each internal call site) into a precise allowlist, and fixes false deprecation warnings emitted on every load/save of a record that merely _contains_ a deprecated column (e.g. `"MJ: AI Agent Runs".AgentState`) even when no code uses it.
  - New memoized `EntityInfo.HasInactiveFields` fast-path gate: entities whose fields are all `Active` (the vast majority) pay only a single cached boolean check in the hot read/write paths.
  - `EntityField.ActiveStatusAssertions` is retained as a `@deprecated` no-op for backward compatibility; the six now-redundant internal suppression toggles were removed. Warning caller strings are now accurate (`BaseEntity.Get`/`Set`) instead of the misleading `"EntityField.Value setter"`.

  **Telemetry (`@memberjunction/core`)**
  - Suppress "load this into a dedicated engine cache" telemetry suggestions for entities that have explicitly opted out of caching (`EntityInfo.AllowCaching = false`), reusing the existing flag as the single source of truth.

  **Quieter operational logging (`@memberjunction/scheduling-engine`, `@memberjunction/ai-agents`, `@memberjunction/server`, `@memberjunction/server-bootstrap`, `@memberjunction/server-bootstrap-lite`)**
  - Scheduled-job no-op runs (e.g. the Agent Memory Manager finding no new activity) now collapse to the engine's `Starting`/`Completed` heartbeat; the per-agent and memory-manager internal traces are verbose-only.
  - Cleaner server startup logging: transient boot spinner, true total timing, less redundant output, and the `CustomColumnPromoter` registration log demoted to verbose-only.

  **"Meet" app + local LiveKit dev (`@memberjunction/ng-explorer-core`, `@memberjunction/livekit-room-server`, `@memberjunction/auth-providers`, `@memberjunction/server`)**
  - Renamed the Realtime app to "Meet", with the Live Room now defaulting to the Realtime co-agent instead of starting with no agent, plus a local LiveKit dev server and supporting docs.

### Patch Changes

- 08c016c: Add `@memberjunction/ai-bridge-livekit-native` — the real native LiveKit room client that wraps `@livekit/rtc-node` behind the `NativeRoomModule` contract `LiveKitNativeMeetingSdk` expects, giving the agent two-way audio (publish the agent's voice + subscribe to per-participant audio for diarized hearing) in a live LiveKit room. `@livekit/rtc-node` is an optionalDependency loaded lazily, so the package builds/tests with no addon (fake-module tests). Also regenerates the pre-built class-registration manifests to include `LoopbackBridge` from `@memberjunction/ai-bridge-server`.
- Updated dependencies [256ab06]
- Updated dependencies [c871a4d]
- Updated dependencies [9b9b484]
- Updated dependencies [d185a5c]
- Updated dependencies [a37bc0c]
- Updated dependencies [3080b58]
- Updated dependencies [e7c2437]
- Updated dependencies [03aa04d]
- Updated dependencies [6a3288b]
- Updated dependencies [37c73f6]
- Updated dependencies [0c6bf61]
- Updated dependencies [ded7a20]
- Updated dependencies [6ac8ca4]
- Updated dependencies [78f834d]
- Updated dependencies [8c896c4]
- Updated dependencies [5fde509]
- Updated dependencies [4ec1732]
- Updated dependencies [6520bea]
- Updated dependencies [008f449]
- Updated dependencies [4b9361b]
- Updated dependencies [675b8b8]
- Updated dependencies [5ebf0e9]
- Updated dependencies [4027e6f]
- Updated dependencies [2f225e4]
- Updated dependencies [b7092ca]
- Updated dependencies [6d970cd]
- Updated dependencies [0fa3cbc]
- Updated dependencies [e4235fd]
- Updated dependencies [3ee0f22]
- Updated dependencies [e8be085]
- Updated dependencies [da5a3dd]
- Updated dependencies [34152e1]
  - @memberjunction/ai-agents@5.42.0
  - @memberjunction/ai-core-plus@5.42.0
  - @memberjunction/ai-prompts@5.42.0
  - @memberjunction/server@5.42.0
  - @memberjunction/core@5.42.0
  - @memberjunction/scheduling-engine@5.42.0
  - @memberjunction/auth-providers@5.42.0
  - @memberjunction/computer-use-engine@5.42.0
  - @memberjunction/remote-browser-server@5.42.0
  - @memberjunction/integration-connectors@5.42.0
  - @memberjunction/actions@5.42.0
  - @memberjunction/communication-types@5.42.0
  - @memberjunction/templates@5.42.0
  - @memberjunction/core-actions@5.42.0
  - @memberjunction/ai-agent-manager@5.42.0
  - @memberjunction/ai-vectors-memory@5.42.0
  - @memberjunction/codegen-lib@5.42.0
  - @memberjunction/integration-engine@5.42.0
  - @memberjunction/ai-bridge-livekit@5.42.0
  - @memberjunction/ai-bridge-server@5.42.0
  - @memberjunction/actions-base@5.42.0
  - @memberjunction/archiving-engine@5.42.0
  - @memberjunction/core-entities@5.42.0
  - @memberjunction/record-set-processor@5.42.0
  - @memberjunction/core-entities-server@5.42.0
  - @memberjunction/database-designer-core@5.42.0
  - @memberjunction/ai-form-builder@5.42.0
  - @memberjunction/action-runtime-host@5.42.0
  - @memberjunction/messaging-adapters@5.42.0
  - @memberjunction/testing-engine@5.42.0
  - @memberjunction/ai-engine-base@5.42.0
  - @memberjunction/ai-reranker@5.42.0
  - @memberjunction/content-autotagging@5.42.0
  - @memberjunction/database-designer-actions@5.42.0
  - @memberjunction/tag-engine-base@5.42.0
  - @memberjunction/ai-recommendations-rex@5.42.0
  - @memberjunction/remote-browser-selfhost@5.42.0
  - @memberjunction/ai-vectors-pinecone@5.42.0
  - @memberjunction/ai-vectors-qdrant@5.42.0
  - @memberjunction/ai-vectors-sqlserver@5.42.0
  - @memberjunction/ai-vectors-pgvector@5.42.0
  - @memberjunction/actions-apollo@5.42.0
  - @memberjunction/actions-bizapps-accounting@5.42.0
  - @memberjunction/actions-bizapps-crm@5.42.0
  - @memberjunction/actions-bizapps-formbuilders@5.42.0
  - @memberjunction/actions-bizapps-lms@5.42.0
  - @memberjunction/actions-bizapps-social@5.42.0
  - @memberjunction/actions-content-autotag@5.42.0
  - @memberjunction/archiving-action@5.42.0
  - @memberjunction/entity-communications-base@5.42.0
  - @memberjunction/communication-ms-graph@5.42.0
  - @memberjunction/communication-sendgrid@5.42.0
  - @memberjunction/doc-utils@5.42.0
  - @memberjunction/encryption@5.42.0
  - @memberjunction/integration-actions@5.42.0
  - @memberjunction/data-context-server@5.42.0
  - @memberjunction/queue@5.42.0
  - @memberjunction/storage@5.42.0
  - @memberjunction/react-linter@5.42.0
  - @memberjunction/scheduling-actions@5.42.0
  - @memberjunction/scheduling-engine-base@5.42.0
  - @memberjunction/search-engine@5.42.0
  - @memberjunction/server-extensions-core@5.42.0
  - @memberjunction/esignature@5.42.0
  - @memberjunction/geo-core@5.42.0
  - @memberjunction/ai-anthropic@5.42.0
  - @memberjunction/ai-assemblyai@5.42.0
  - @memberjunction/ai-azure@5.42.0
  - @memberjunction/ai-bedrock@5.42.0
  - @memberjunction/ai-betty-bot@5.42.0
  - @memberjunction/ai-blackforestlabs@5.42.0
  - @memberjunction/ai-cerebras@5.42.0
  - @memberjunction/ai-cohere@5.42.0
  - @memberjunction/ai-elevenlabs@5.42.0
  - @memberjunction/ai-fireworks@5.42.0
  - @memberjunction/ai-gemini@5.42.0
  - @memberjunction/ai-groq@5.42.0
  - @memberjunction/ai-heygen@5.42.0
  - @memberjunction/ai-inception@5.42.0
  - @memberjunction/ai-inworld@5.42.0
  - @memberjunction/ai-lmstudio@5.42.0
  - @memberjunction/ai-llamacpp@5.42.0
  - @memberjunction/ai-local-embeddings@5.42.0
  - @memberjunction/ai-minimax@5.42.0
  - @memberjunction/ai-mistral@5.42.0
  - @memberjunction/ai-ollama@5.42.0
  - @memberjunction/ai-openai@5.42.0
  - @memberjunction/ai-openrouter@5.42.0
  - @memberjunction/ai-vertex@5.42.0
  - @memberjunction/ai-zhipu@5.42.0
  - @memberjunction/ai-xai@5.42.0
  - @memberjunction/esignature-docusign@5.42.0
  - @memberjunction/esignature-dropboxsign@5.42.0
  - @memberjunction/esignature-pandadoc@5.42.0
  - @memberjunction/ai-provider-bundle@5.42.0

## 5.41.0

### Minor Changes

- cd6c5f0: Realtime AI Agents wave 3: consolidated v5.41 migration (sessions, channels, co-agent schema) with the AIAgentCoAgent affinity registry replacing AIAgentPairedAgent — typed relationship vocabulary (CoAgent implemented; Peer/Delegate/Fallback/Reviewer/Observer reserved), type-level co-agent defaults as junction rows (removing the only FK cycle in core MJ), and the full code sweep (engine cache, resolver resolution chain, server-side invariants, client pairing reads, regenerated manifests). Realtime UX: progressive-disclosure voice console with persisted captions preference, user-owned composer and tabs toggles, audio-reactive visuals; whiteboard pages/multi-select and review-persistence fixes. Gemini Live triggering turns ride realtime text so widget clicks/typed input/narration speak immediately on native-audio models. CodeGen: single-winner IsNameField enforcement with eligibility guardrail fixes, SCC-based cycle diagnostics, and clean-database bootstrap robustness (conditional engine registry datasets).
- a5f5472: Remote Browser channel + new realtime voice providers + computer-use enrichment.
  - **Remote Browser channel** (`@memberjunction/remote-browser-*`): an in-house realtime channel where an agent drives a live, CDP-connected browser while it talks (sales demos, support walkthroughs, trainer agents). New `AIRemoteBrowserProvider` registry (migration V202606161000) with JSONType capability gating; a universal `remote-browser-base` (driver family + `RemoteBrowserEngineBase`), a shared `remote-browser-cdp` kit (one lossless action mapper + `CdpRemoteBrowserSession`), a `remote-browser-server` engine + `RemoteBrowserChannel` (control arbiter, control modes AgentOnly/ViewOnly/Collaborative vs strategies ComputerUse/NativeAI), and five thin backends (Self-Hosted Chrome, Browserbase, Steel, Browserless, Hyperbrowser).
  - **computer-use** enriched additively into a complete browser-I/O + perception engine: CSS-selector-aware actions, CDP screencast, MouseMove, accessibility-snapshot/QueryElement/GetVisibleText/GetTitle/WaitForLoadState — every consumer benefits, existing vision/coordinate path unchanged.
  - **New realtime model providers**: xAI Grok Voice (`@memberjunction/ai-xai`, OpenAI-Realtime-compatible) and Inworld (`@memberjunction/ai-inworld`), with vendor/model seeds.
  - **Console logging improvements** across `@memberjunction/ai-core-plus`, `ai-engine-base`, `ai-prompts`, `aiengine`, `cli`, `generic-database-provider`, `metadata-sync`, and the bootstrap/forms packages.

### Patch Changes

- 15b743b: Real-Time AI Agents — Sessions, Channels & the Realtime Model (plans/ai-agent-sessions.md). Adds the AIAgentSession/AIAgentChannel/AIAgentSessionChannel schema (+ AgentSessionID on AIAgentRun/ConversationDetail, CloseReason on AIAgentSession); the BaseRealtimeModel server primitive with OpenAIRealtime + GeminiRealtime drivers (server-bridged StartSession and client-direct ephemeral-token CreateClientSession, optional SendContextNote/RequestSpokenUpdate interim updates); the new @memberjunction/ai-realtime-client package with the BaseRealtimeClient browser abstraction + OpenAI/Gemini client drivers resolved via ClassFactory by provider key; the Realtime agent type + Voice Co-Agent with RealtimeSessionRunner/RealtimeToolBroker, AgentMemoryContextBuilder extraction, server session lifecycle (SessionManager, SessionJanitor, start/close/heartbeat + client-direct resolvers with delegated-run progress streaming, AwaitingFeedback resume, co-agent observability runs, user-selectable realtime model); the full-panel realtime voice call UX in ng-conversations (phone trigger + agent/model picker, banner/thread/activity rail, delegation working/result cards with provenance, ephemeral paced first-person progress narration driven by DB prompt templates, in-call text composer); Realtime Voice admin (AI Analytics dashboard sections, session/channel custom forms, agent Runs|Sessions execution history); and Query Builder/Strategist reliability fixes (entity catalog in prompt, Get Entity Details sample caps + semantic fallback, plan formatting). Also: the standalone @memberjunction/ng-whiteboard package (collaborative board with agent tool API, sandboxed interactive widgets + input bridge, markdown panels, exports, cancelable before/after events); ElevenLabs Agents + AssemblyAI Voice Agent realtime provider pairs (4-provider matrix, zero contract changes); session review mode with multi-leg resume carryover (timeline dividers, artifact junction closure, prior-transcript model hydration); delegation cancel channel; usage telemetry relay; Realtime Co-Agent rename with run-step/prompt-run observability.
- Updated dependencies [8fd6f59]
- Updated dependencies [a69b0fa]
- Updated dependencies [6f227ab]
- Updated dependencies [1e81848]
- Updated dependencies [2e48d1a]
- Updated dependencies [84089ae]
- Updated dependencies [34d17e2]
- Updated dependencies [cd6c5f0]
- Updated dependencies [8c8b658]
- Updated dependencies [659ee5b]
- Updated dependencies [cc604aa]
- Updated dependencies [15b743b]
- Updated dependencies [a5f5472]
- Updated dependencies [ddaa30e]
- Updated dependencies [cb1c102]
- Updated dependencies [1568bae]
- Updated dependencies [4b3fb9d]
  - @memberjunction/core@5.41.0
  - @memberjunction/core-entities@5.41.0
  - @memberjunction/core-entities-server@5.41.0
  - @memberjunction/server@5.41.0
  - @memberjunction/codegen-lib@5.41.0
  - @memberjunction/ai-agents@5.41.0
  - @memberjunction/ai-xai@5.41.0
  - @memberjunction/scheduling-engine@5.41.0
  - @memberjunction/ai-gemini@5.41.0
  - @memberjunction/ai-cohere@5.41.0
  - @memberjunction/ai-vertex@5.41.0
  - @memberjunction/ai-engine-base@5.41.0
  - @memberjunction/ai-elevenlabs@5.41.0
  - @memberjunction/ai-core-plus@5.41.0
  - @memberjunction/ai-openai@5.41.0
  - @memberjunction/ai-assemblyai@5.41.0
  - @memberjunction/core-actions@5.41.0
  - @memberjunction/remote-browser-server@5.41.0
  - @memberjunction/remote-browser-selfhost@5.41.0
  - @memberjunction/ai-inworld@5.41.0
  - @memberjunction/ai-provider-bundle@5.41.0
  - @memberjunction/ai-agent-manager@5.41.0
  - @memberjunction/database-designer-actions@5.41.0
  - @memberjunction/database-designer-core@5.41.0
  - @memberjunction/ai-form-builder@5.41.0
  - @memberjunction/tag-engine-base@5.41.0
  - @memberjunction/computer-use-engine@5.41.0
  - @memberjunction/ai-recommendations-rex@5.41.0
  - @memberjunction/ai-reranker@5.41.0
  - @memberjunction/ai-vectors-memory@5.41.0
  - @memberjunction/ai-vectors-pinecone@5.41.0
  - @memberjunction/ai-vectors-qdrant@5.41.0
  - @memberjunction/ai-vectors-sqlserver@5.41.0
  - @memberjunction/ai-vectors-pgvector@5.41.0
  - @memberjunction/actions-apollo@5.41.0
  - @memberjunction/actions-base@5.41.0
  - @memberjunction/actions-bizapps-accounting@5.41.0
  - @memberjunction/actions-bizapps-crm@5.41.0
  - @memberjunction/actions-bizapps-formbuilders@5.41.0
  - @memberjunction/actions-bizapps-lms@5.41.0
  - @memberjunction/actions-bizapps-social@5.41.0
  - @memberjunction/actions-content-autotag@5.41.0
  - @memberjunction/actions@5.41.0
  - @memberjunction/action-runtime-host@5.41.0
  - @memberjunction/archiving-action@5.41.0
  - @memberjunction/archiving-engine@5.41.0
  - @memberjunction/auth-providers@5.41.0
  - @memberjunction/communication-types@5.41.0
  - @memberjunction/entity-communications-base@5.41.0
  - @memberjunction/communication-ms-graph@5.41.0
  - @memberjunction/communication-sendgrid@5.41.0
  - @memberjunction/content-autotagging@5.41.0
  - @memberjunction/doc-utils@5.41.0
  - @memberjunction/encryption@5.41.0
  - @memberjunction/integration-actions@5.41.0
  - @memberjunction/integration-connectors@5.41.0
  - @memberjunction/integration-engine@5.41.0
  - @memberjunction/data-context-server@5.41.0
  - @memberjunction/queue@5.41.0
  - @memberjunction/storage@5.41.0
  - @memberjunction/messaging-adapters@5.41.0
  - @memberjunction/react-linter@5.41.0
  - @memberjunction/scheduling-actions@5.41.0
  - @memberjunction/scheduling-engine-base@5.41.0
  - @memberjunction/search-engine@5.41.0
  - @memberjunction/server-extensions-core@5.41.0
  - @memberjunction/templates@5.41.0
  - @memberjunction/testing-engine@5.41.0
  - @memberjunction/esignature@5.41.0
  - @memberjunction/geo-core@5.41.0
  - @memberjunction/ai-anthropic@5.41.0
  - @memberjunction/ai-azure@5.41.0
  - @memberjunction/ai-bedrock@5.41.0
  - @memberjunction/ai-betty-bot@5.41.0
  - @memberjunction/ai-blackforestlabs@5.41.0
  - @memberjunction/ai-cerebras@5.41.0
  - @memberjunction/ai-fireworks@5.41.0
  - @memberjunction/ai-groq@5.41.0
  - @memberjunction/ai-heygen@5.41.0
  - @memberjunction/ai-inception@5.41.0
  - @memberjunction/ai-lmstudio@5.41.0
  - @memberjunction/ai-llamacpp@5.41.0
  - @memberjunction/ai-local-embeddings@5.41.0
  - @memberjunction/ai-minimax@5.41.0
  - @memberjunction/ai-mistral@5.41.0
  - @memberjunction/ai-ollama@5.41.0
  - @memberjunction/ai-openrouter@5.41.0
  - @memberjunction/ai-zhipu@5.41.0
  - @memberjunction/esignature-docusign@5.41.0
  - @memberjunction/esignature-dropboxsign@5.41.0
  - @memberjunction/esignature-pandadoc@5.41.0

## 5.40.2

### Patch Changes

- 3da89ef: Add configurable CORS origins and opt-in rate limiting to MJ Server, add client-side permission evaluation for component artifacts, and fix CI publish failures in light-command and db-auto-doc bootstrap
- Updated dependencies [3da89ef]
- Updated dependencies [1131ff9]
- Updated dependencies [da2ee38]
  - @memberjunction/server@5.40.2
  - @memberjunction/core-entities-server@5.40.2
  - @memberjunction/ai-agents@5.40.2
  - @memberjunction/core-actions@5.40.2
  - @memberjunction/codegen-lib@5.40.2
  - @memberjunction/ai-agent-manager@5.40.2
  - @memberjunction/database-designer-core@5.40.2
  - @memberjunction/ai-form-builder@5.40.2
  - @memberjunction/action-runtime-host@5.40.2
  - @memberjunction/messaging-adapters@5.40.2
  - @memberjunction/scheduling-engine@5.40.2
  - @memberjunction/testing-engine@5.40.2
  - @memberjunction/communication-ms-graph@5.40.2
  - @memberjunction/actions-content-autotag@5.40.2
  - @memberjunction/database-designer-actions@5.40.2
  - @memberjunction/computer-use-engine@5.40.2
  - @memberjunction/ai-engine-base@5.40.2
  - @memberjunction/ai-core-plus@5.40.2
  - @memberjunction/tag-engine-base@5.40.2
  - @memberjunction/ai-anthropic@5.40.2
  - @memberjunction/ai-azure@5.40.2
  - @memberjunction/ai-bedrock@5.40.2
  - @memberjunction/ai-betty-bot@5.40.2
  - @memberjunction/ai-blackforestlabs@5.40.2
  - @memberjunction/ai-provider-bundle@5.40.2
  - @memberjunction/ai-cerebras@5.40.2
  - @memberjunction/ai-cohere@5.40.2
  - @memberjunction/ai-elevenlabs@5.40.2
  - @memberjunction/ai-fireworks@5.40.2
  - @memberjunction/ai-gemini@5.40.2
  - @memberjunction/ai-groq@5.40.2
  - @memberjunction/ai-heygen@5.40.2
  - @memberjunction/ai-inception@5.40.2
  - @memberjunction/ai-lmstudio@5.40.2
  - @memberjunction/ai-llamacpp@5.40.2
  - @memberjunction/ai-local-embeddings@5.40.2
  - @memberjunction/ai-minimax@5.40.2
  - @memberjunction/ai-mistral@5.40.2
  - @memberjunction/ai-ollama@5.40.2
  - @memberjunction/ai-openai@5.40.2
  - @memberjunction/ai-openrouter@5.40.2
  - @memberjunction/ai-recommendations-rex@5.40.2
  - @memberjunction/ai-vertex@5.40.2
  - @memberjunction/ai-zhipu@5.40.2
  - @memberjunction/ai-xai@5.40.2
  - @memberjunction/ai-reranker@5.40.2
  - @memberjunction/ai-vectors-memory@5.40.2
  - @memberjunction/ai-vectors-pinecone@5.40.2
  - @memberjunction/ai-vectors-qdrant@5.40.2
  - @memberjunction/ai-vectors-sqlserver@5.40.2
  - @memberjunction/ai-vectors-pgvector@5.40.2
  - @memberjunction/actions-apollo@5.40.2
  - @memberjunction/actions-base@5.40.2
  - @memberjunction/actions-bizapps-accounting@5.40.2
  - @memberjunction/actions-bizapps-crm@5.40.2
  - @memberjunction/actions-bizapps-formbuilders@5.40.2
  - @memberjunction/actions-bizapps-lms@5.40.2
  - @memberjunction/actions-bizapps-social@5.40.2
  - @memberjunction/actions@5.40.2
  - @memberjunction/archiving-action@5.40.2
  - @memberjunction/archiving-engine@5.40.2
  - @memberjunction/auth-providers@5.40.2
  - @memberjunction/communication-types@5.40.2
  - @memberjunction/entity-communications-base@5.40.2
  - @memberjunction/communication-sendgrid@5.40.2
  - @memberjunction/content-autotagging@5.40.2
  - @memberjunction/doc-utils@5.40.2
  - @memberjunction/encryption@5.40.2
  - @memberjunction/integration-actions@5.40.2
  - @memberjunction/integration-connectors@5.40.2
  - @memberjunction/integration-engine@5.40.2
  - @memberjunction/core@5.40.2
  - @memberjunction/core-entities@5.40.2
  - @memberjunction/data-context-server@5.40.2
  - @memberjunction/queue@5.40.2
  - @memberjunction/storage@5.40.2
  - @memberjunction/react-linter@5.40.2
  - @memberjunction/scheduling-actions@5.40.2
  - @memberjunction/scheduling-engine-base@5.40.2
  - @memberjunction/search-engine@5.40.2
  - @memberjunction/server-extensions-core@5.40.2
  - @memberjunction/templates@5.40.2
  - @memberjunction/esignature@5.40.2
  - @memberjunction/esignature-docusign@5.40.2
  - @memberjunction/esignature-dropboxsign@5.40.2
  - @memberjunction/esignature-pandadoc@5.40.2
  - @memberjunction/geo-core@5.40.2

## 5.40.1

### Patch Changes

- Updated dependencies [e50381b]
  - @memberjunction/core@5.40.1
  - @memberjunction/ai-agent-manager@5.40.1
  - @memberjunction/ai-agents@5.40.1
  - @memberjunction/ai-engine-base@5.40.1
  - @memberjunction/ai-core-plus@5.40.1
  - @memberjunction/database-designer-actions@5.40.1
  - @memberjunction/database-designer-core@5.40.1
  - @memberjunction/ai-form-builder@5.40.1
  - @memberjunction/tag-engine-base@5.40.1
  - @memberjunction/computer-use-engine@5.40.1
  - @memberjunction/ai-recommendations-rex@5.40.1
  - @memberjunction/ai-reranker@5.40.1
  - @memberjunction/ai-vectors-memory@5.40.1
  - @memberjunction/ai-vectors-pinecone@5.40.1
  - @memberjunction/ai-vectors-qdrant@5.40.1
  - @memberjunction/ai-vectors-sqlserver@5.40.1
  - @memberjunction/ai-vectors-pgvector@5.40.1
  - @memberjunction/actions-apollo@5.40.1
  - @memberjunction/actions-base@5.40.1
  - @memberjunction/actions-bizapps-accounting@5.40.1
  - @memberjunction/actions-bizapps-crm@5.40.1
  - @memberjunction/actions-bizapps-formbuilders@5.40.1
  - @memberjunction/actions-bizapps-lms@5.40.1
  - @memberjunction/actions-bizapps-social@5.40.1
  - @memberjunction/actions-content-autotag@5.40.1
  - @memberjunction/core-actions@5.40.1
  - @memberjunction/actions@5.40.1
  - @memberjunction/action-runtime-host@5.40.1
  - @memberjunction/archiving-action@5.40.1
  - @memberjunction/archiving-engine@5.40.1
  - @memberjunction/auth-providers@5.40.1
  - @memberjunction/codegen-lib@5.40.1
  - @memberjunction/communication-types@5.40.1
  - @memberjunction/entity-communications-base@5.40.1
  - @memberjunction/communication-ms-graph@5.40.1
  - @memberjunction/communication-sendgrid@5.40.1
  - @memberjunction/content-autotagging@5.40.1
  - @memberjunction/doc-utils@5.40.1
  - @memberjunction/encryption@5.40.1
  - @memberjunction/integration-actions@5.40.1
  - @memberjunction/integration-connectors@5.40.1
  - @memberjunction/integration-engine@5.40.1
  - @memberjunction/core-entities@5.40.1
  - @memberjunction/core-entities-server@5.40.1
  - @memberjunction/data-context-server@5.40.1
  - @memberjunction/queue@5.40.1
  - @memberjunction/server@5.40.1
  - @memberjunction/storage@5.40.1
  - @memberjunction/messaging-adapters@5.40.1
  - @memberjunction/react-linter@5.40.1
  - @memberjunction/scheduling-actions@5.40.1
  - @memberjunction/scheduling-engine-base@5.40.1
  - @memberjunction/scheduling-engine@5.40.1
  - @memberjunction/search-engine@5.40.1
  - @memberjunction/server-extensions-core@5.40.1
  - @memberjunction/templates@5.40.1
  - @memberjunction/testing-engine@5.40.1
  - @memberjunction/esignature@5.40.1
  - @memberjunction/geo-core@5.40.1
  - @memberjunction/ai-provider-bundle@5.40.1
  - @memberjunction/esignature-docusign@5.40.1
  - @memberjunction/esignature-dropboxsign@5.40.1
  - @memberjunction/esignature-pandadoc@5.40.1
  - @memberjunction/ai-anthropic@5.40.1
  - @memberjunction/ai-azure@5.40.1
  - @memberjunction/ai-bedrock@5.40.1
  - @memberjunction/ai-betty-bot@5.40.1
  - @memberjunction/ai-blackforestlabs@5.40.1
  - @memberjunction/ai-cerebras@5.40.1
  - @memberjunction/ai-cohere@5.40.1
  - @memberjunction/ai-elevenlabs@5.40.1
  - @memberjunction/ai-fireworks@5.40.1
  - @memberjunction/ai-gemini@5.40.1
  - @memberjunction/ai-groq@5.40.1
  - @memberjunction/ai-heygen@5.40.1
  - @memberjunction/ai-inception@5.40.1
  - @memberjunction/ai-lmstudio@5.40.1
  - @memberjunction/ai-llamacpp@5.40.1
  - @memberjunction/ai-local-embeddings@5.40.1
  - @memberjunction/ai-minimax@5.40.1
  - @memberjunction/ai-mistral@5.40.1
  - @memberjunction/ai-ollama@5.40.1
  - @memberjunction/ai-openai@5.40.1
  - @memberjunction/ai-openrouter@5.40.1
  - @memberjunction/ai-vertex@5.40.1
  - @memberjunction/ai-zhipu@5.40.1
  - @memberjunction/ai-xai@5.40.1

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
- Updated dependencies [7bbfd62]
- Updated dependencies [f2cca15]
- Updated dependencies [43e6c0f]
- Updated dependencies [253a188]
- Updated dependencies [b2e1937]
- Updated dependencies [9ddea03]
- Updated dependencies [6ea4de7]
- Updated dependencies [54c9526]
  - @memberjunction/server@5.40.0
  - @memberjunction/core@5.40.0
  - @memberjunction/core-entities@5.40.0
  - @memberjunction/codegen-lib@5.40.0
  - @memberjunction/ai-agents@5.40.0
  - @memberjunction/auth-providers@5.40.0
  - @memberjunction/content-autotagging@5.40.0
  - @memberjunction/core-actions@5.40.0
  - @memberjunction/tag-engine-base@5.40.0
  - @memberjunction/esignature@5.40.0
  - @memberjunction/esignature-docusign@5.40.0
  - @memberjunction/esignature-dropboxsign@5.40.0
  - @memberjunction/esignature-pandadoc@5.40.0
  - @memberjunction/scheduling-engine@5.40.0
  - @memberjunction/ai-agent-manager@5.40.0
  - @memberjunction/ai-engine-base@5.40.0
  - @memberjunction/ai-core-plus@5.40.0
  - @memberjunction/database-designer-actions@5.40.0
  - @memberjunction/database-designer-core@5.40.0
  - @memberjunction/ai-form-builder@5.40.0
  - @memberjunction/computer-use-engine@5.40.0
  - @memberjunction/ai-recommendations-rex@5.40.0
  - @memberjunction/ai-reranker@5.40.0
  - @memberjunction/ai-vectors-memory@5.40.0
  - @memberjunction/ai-vectors-pinecone@5.40.0
  - @memberjunction/ai-vectors-qdrant@5.40.0
  - @memberjunction/ai-vectors-sqlserver@5.40.0
  - @memberjunction/ai-vectors-pgvector@5.40.0
  - @memberjunction/actions-apollo@5.40.0
  - @memberjunction/actions-base@5.40.0
  - @memberjunction/actions-bizapps-accounting@5.40.0
  - @memberjunction/actions-bizapps-crm@5.40.0
  - @memberjunction/actions-bizapps-formbuilders@5.40.0
  - @memberjunction/actions-bizapps-lms@5.40.0
  - @memberjunction/actions-bizapps-social@5.40.0
  - @memberjunction/actions-content-autotag@5.40.0
  - @memberjunction/actions@5.40.0
  - @memberjunction/action-runtime-host@5.40.0
  - @memberjunction/archiving-action@5.40.0
  - @memberjunction/archiving-engine@5.40.0
  - @memberjunction/communication-types@5.40.0
  - @memberjunction/entity-communications-base@5.40.0
  - @memberjunction/communication-ms-graph@5.40.0
  - @memberjunction/communication-sendgrid@5.40.0
  - @memberjunction/doc-utils@5.40.0
  - @memberjunction/encryption@5.40.0
  - @memberjunction/integration-actions@5.40.0
  - @memberjunction/integration-connectors@5.40.0
  - @memberjunction/integration-engine@5.40.0
  - @memberjunction/core-entities-server@5.40.0
  - @memberjunction/data-context-server@5.40.0
  - @memberjunction/queue@5.40.0
  - @memberjunction/storage@5.40.0
  - @memberjunction/messaging-adapters@5.40.0
  - @memberjunction/react-linter@5.40.0
  - @memberjunction/scheduling-actions@5.40.0
  - @memberjunction/scheduling-engine-base@5.40.0
  - @memberjunction/search-engine@5.40.0
  - @memberjunction/server-extensions-core@5.40.0
  - @memberjunction/templates@5.40.0
  - @memberjunction/testing-engine@5.40.0
  - @memberjunction/geo-core@5.40.0
  - @memberjunction/ai-provider-bundle@5.40.0
  - @memberjunction/ai-anthropic@5.40.0
  - @memberjunction/ai-azure@5.40.0
  - @memberjunction/ai-bedrock@5.40.0
  - @memberjunction/ai-betty-bot@5.40.0
  - @memberjunction/ai-blackforestlabs@5.40.0
  - @memberjunction/ai-cerebras@5.40.0
  - @memberjunction/ai-cohere@5.40.0
  - @memberjunction/ai-elevenlabs@5.40.0
  - @memberjunction/ai-fireworks@5.40.0
  - @memberjunction/ai-gemini@5.40.0
  - @memberjunction/ai-groq@5.40.0
  - @memberjunction/ai-heygen@5.40.0
  - @memberjunction/ai-inception@5.40.0
  - @memberjunction/ai-lmstudio@5.40.0
  - @memberjunction/ai-llamacpp@5.40.0
  - @memberjunction/ai-local-embeddings@5.40.0
  - @memberjunction/ai-minimax@5.40.0
  - @memberjunction/ai-mistral@5.40.0
  - @memberjunction/ai-ollama@5.40.0
  - @memberjunction/ai-openai@5.40.0
  - @memberjunction/ai-openrouter@5.40.0
  - @memberjunction/ai-vertex@5.40.0
  - @memberjunction/ai-zhipu@5.40.0
  - @memberjunction/ai-xai@5.40.0

## 5.39.0

### Patch Changes

- 7dfacc7: Add support for storing and querying embeddings inside the application's own database instead of a separate vector service. `VectorDBBase` gains an `IColocatedVectorHost` adapter (implemented by the PostgreSQL and SQL Server data providers) and a `ColocatedQuery` API; the new `PgVectorColocated` provider does vector + keyword (RRF) search in one statement, and the new `@memberjunction/ai-vectors-sqlserver` package adds a SQL Server 2025 native `VECTOR` provider with sibling-table and entity-column storage modes. `VectorSearchProvider` and `EntityVectorSyncer` route these indexes through the borrowed connection.
- Updated dependencies [26761b8]
- Updated dependencies [3d4510c]
- Updated dependencies [361eb4c]
- Updated dependencies [f4bf584]
- Updated dependencies [f60e340]
- Updated dependencies [7dfacc7]
- Updated dependencies [0bef51b]
- Updated dependencies [a1e2776]
- Updated dependencies [93a99a4]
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
- Updated dependencies [984f74e]
- Updated dependencies [315ff4d]
- Updated dependencies [f1e52fa]
- Updated dependencies [a101a34]
  - @memberjunction/actions@5.39.0
  - @memberjunction/ai-agents@5.39.0
  - @memberjunction/server@5.39.0
  - @memberjunction/scheduling-engine@5.39.0
  - @memberjunction/core@5.39.0
  - @memberjunction/ai-vectors-pgvector@5.39.0
  - @memberjunction/ai-vectors-sqlserver@5.39.0
  - @memberjunction/search-engine@5.39.0
  - @memberjunction/integration-engine@5.39.0
  - @memberjunction/integration-connectors@5.39.0
  - @memberjunction/ai-core-plus@5.39.0
  - @memberjunction/core-entities@5.39.0
  - @memberjunction/codegen-lib@5.39.0
  - @memberjunction/core-actions@5.39.0
  - @memberjunction/core-entities-server@5.39.0
  - @memberjunction/ai-gemini@5.39.0
  - @memberjunction/ai-anthropic@5.39.0
  - @memberjunction/ai-azure@5.39.0
  - @memberjunction/ai-bedrock@5.39.0
  - @memberjunction/ai-cerebras@5.39.0
  - @memberjunction/ai-fireworks@5.39.0
  - @memberjunction/ai-groq@5.39.0
  - @memberjunction/ai-openai@5.39.0
  - @memberjunction/ai-engine-base@5.39.0
  - @memberjunction/ai-openrouter@5.39.0
  - @memberjunction/react-linter@5.39.0
  - @memberjunction/computer-use-engine@5.39.0
  - @memberjunction/database-designer-actions@5.39.0
  - @memberjunction/ai-form-builder@5.39.0
  - @memberjunction/actions-apollo@5.39.0
  - @memberjunction/actions-bizapps-accounting@5.39.0
  - @memberjunction/actions-bizapps-crm@5.39.0
  - @memberjunction/actions-bizapps-formbuilders@5.39.0
  - @memberjunction/actions-bizapps-lms@5.39.0
  - @memberjunction/actions-bizapps-social@5.39.0
  - @memberjunction/actions-content-autotag@5.39.0
  - @memberjunction/action-runtime-host@5.39.0
  - @memberjunction/archiving-action@5.39.0
  - @memberjunction/integration-actions@5.39.0
  - @memberjunction/scheduling-actions@5.39.0
  - @memberjunction/ai-agent-manager@5.39.0
  - @memberjunction/database-designer-core@5.39.0
  - @memberjunction/messaging-adapters@5.39.0
  - @memberjunction/testing-engine@5.39.0
  - @memberjunction/tag-engine-base@5.39.0
  - @memberjunction/ai-recommendations-rex@5.39.0
  - @memberjunction/ai-reranker@5.39.0
  - @memberjunction/ai-vectors-memory@5.39.0
  - @memberjunction/ai-vectors-pinecone@5.39.0
  - @memberjunction/ai-vectors-qdrant@5.39.0
  - @memberjunction/actions-base@5.39.0
  - @memberjunction/archiving-engine@5.39.0
  - @memberjunction/communication-types@5.39.0
  - @memberjunction/entity-communications-base@5.39.0
  - @memberjunction/communication-ms-graph@5.39.0
  - @memberjunction/communication-sendgrid@5.39.0
  - @memberjunction/content-autotagging@5.39.0
  - @memberjunction/doc-utils@5.39.0
  - @memberjunction/encryption@5.39.0
  - @memberjunction/data-context-server@5.39.0
  - @memberjunction/queue@5.39.0
  - @memberjunction/storage@5.39.0
  - @memberjunction/scheduling-engine-base@5.39.0
  - @memberjunction/server-extensions-core@5.39.0
  - @memberjunction/templates@5.39.0
  - @memberjunction/geo-core@5.39.0
  - @memberjunction/ai-provider-bundle@5.39.0
  - @memberjunction/ai-vertex@5.39.0
  - @memberjunction/ai-betty-bot@5.39.0
  - @memberjunction/ai-blackforestlabs@5.39.0
  - @memberjunction/ai-cohere@5.39.0
  - @memberjunction/ai-elevenlabs@5.39.0
  - @memberjunction/ai-heygen@5.39.0
  - @memberjunction/ai-inception@5.39.0
  - @memberjunction/ai-lmstudio@5.39.0
  - @memberjunction/ai-llamacpp@5.39.0
  - @memberjunction/ai-local-embeddings@5.39.0
  - @memberjunction/ai-minimax@5.39.0
  - @memberjunction/ai-mistral@5.39.0
  - @memberjunction/ai-ollama@5.39.0
  - @memberjunction/ai-zhipu@5.39.0
  - @memberjunction/ai-xai@5.39.0

## 5.38.0

### Patch Changes

- ebb0e3d: Eliminate provider.Refresh() from query save/delete paths, introduce MJQueryEntityExtended with child-relationship getters and business logic, migrate all QueryInfo consumers outside MJCore to use QueryEngine and entity types, remove dead QueryCacheManager, and replace 12 redundant RunView calls with QueryEngine cache reads. Fixes major performance bottleneck on large-entity deployments where every query save reloaded the entire metadata graph.
- Updated dependencies [6b6c321]
- Updated dependencies [67d6562]
- Updated dependencies [4ee0b06]
- Updated dependencies [30f598d]
- Updated dependencies [748b2e7]
- Updated dependencies [ce7d2f5]
- Updated dependencies [b2ad244]
- Updated dependencies [275afda]
- Updated dependencies [8bd97f3]
- Updated dependencies [6a3ac36]
- Updated dependencies [918d663]
- Updated dependencies [c0b40c0]
- Updated dependencies [b2e6782]
- Updated dependencies [d5a51b3]
- Updated dependencies [b26d0ee]
- Updated dependencies [3d739a3]
- Updated dependencies [48dc77a]
- Updated dependencies [ebb0e3d]
  - @memberjunction/ai-agents@5.38.0
  - @memberjunction/ai-core-plus@5.38.0
  - @memberjunction/computer-use-engine@5.38.0
  - @memberjunction/testing-engine@5.38.0
  - @memberjunction/core@5.38.0
  - @memberjunction/content-autotagging@5.38.0
  - @memberjunction/core-entities@5.38.0
  - @memberjunction/server@5.38.0
  - @memberjunction/codegen-lib@5.38.0
  - @memberjunction/search-engine@5.38.0
  - @memberjunction/core-actions@5.38.0
  - @memberjunction/core-entities-server@5.38.0
  - @memberjunction/ai-agent-manager@5.38.0
  - @memberjunction/database-designer-core@5.38.0
  - @memberjunction/ai-form-builder@5.38.0
  - @memberjunction/action-runtime-host@5.38.0
  - @memberjunction/messaging-adapters@5.38.0
  - @memberjunction/scheduling-engine@5.38.0
  - @memberjunction/ai-engine-base@5.38.0
  - @memberjunction/ai-reranker@5.38.0
  - @memberjunction/templates@5.38.0
  - @memberjunction/ai-vectors-pinecone@5.38.0
  - @memberjunction/communication-ms-graph@5.38.0
  - @memberjunction/queue@5.38.0
  - @memberjunction/database-designer-actions@5.38.0
  - @memberjunction/tag-engine-base@5.38.0
  - @memberjunction/ai-recommendations-rex@5.38.0
  - @memberjunction/ai-vectors-memory@5.38.0
  - @memberjunction/ai-vectors-qdrant@5.38.0
  - @memberjunction/ai-vectors-pgvector@5.38.0
  - @memberjunction/actions-apollo@5.38.0
  - @memberjunction/actions-base@5.38.0
  - @memberjunction/actions-bizapps-accounting@5.38.0
  - @memberjunction/actions-bizapps-crm@5.38.0
  - @memberjunction/actions-bizapps-formbuilders@5.38.0
  - @memberjunction/actions-bizapps-lms@5.38.0
  - @memberjunction/actions-bizapps-social@5.38.0
  - @memberjunction/actions-content-autotag@5.38.0
  - @memberjunction/actions@5.38.0
  - @memberjunction/archiving-action@5.38.0
  - @memberjunction/archiving-engine@5.38.0
  - @memberjunction/communication-types@5.38.0
  - @memberjunction/entity-communications-base@5.38.0
  - @memberjunction/communication-sendgrid@5.38.0
  - @memberjunction/doc-utils@5.38.0
  - @memberjunction/encryption@5.38.0
  - @memberjunction/integration-actions@5.38.0
  - @memberjunction/integration-connectors@5.38.0
  - @memberjunction/integration-engine@5.38.0
  - @memberjunction/data-context-server@5.38.0
  - @memberjunction/storage@5.38.0
  - @memberjunction/react-linter@5.38.0
  - @memberjunction/scheduling-actions@5.38.0
  - @memberjunction/scheduling-engine-base@5.38.0
  - @memberjunction/server-extensions-core@5.38.0
  - @memberjunction/geo-core@5.38.0
  - @memberjunction/ai-anthropic@5.38.0
  - @memberjunction/ai-azure@5.38.0
  - @memberjunction/ai-bedrock@5.38.0
  - @memberjunction/ai-betty-bot@5.38.0
  - @memberjunction/ai-blackforestlabs@5.38.0
  - @memberjunction/ai-cerebras@5.38.0
  - @memberjunction/ai-cohere@5.38.0
  - @memberjunction/ai-elevenlabs@5.38.0
  - @memberjunction/ai-fireworks@5.38.0
  - @memberjunction/ai-gemini@5.38.0
  - @memberjunction/ai-groq@5.38.0
  - @memberjunction/ai-heygen@5.38.0
  - @memberjunction/ai-inception@5.38.0
  - @memberjunction/ai-lmstudio@5.38.0
  - @memberjunction/ai-llamacpp@5.38.0
  - @memberjunction/ai-local-embeddings@5.38.0
  - @memberjunction/ai-minimax@5.38.0
  - @memberjunction/ai-mistral@5.38.0
  - @memberjunction/ai-ollama@5.38.0
  - @memberjunction/ai-openai@5.38.0
  - @memberjunction/ai-openrouter@5.38.0
  - @memberjunction/ai-vertex@5.38.0
  - @memberjunction/ai-zhipu@5.38.0
  - @memberjunction/ai-xai@5.38.0
  - @memberjunction/ai-provider-bundle@5.38.0

## 5.37.0

### Patch Changes

- 464f30c: Refresh pre-built class registration manifests from a full repo-wide rebuild.
- Updated dependencies [e32f21f]
- Updated dependencies [baf3032]
- Updated dependencies [22b775f]
- Updated dependencies [1af94d0]
- Updated dependencies [4f15f31]
- Updated dependencies [f5531e0]
  - @memberjunction/core-actions@5.37.0
  - @memberjunction/codegen-lib@5.37.0
  - @memberjunction/ai-core-plus@5.37.0
  - @memberjunction/server@5.37.0
  - @memberjunction/actions@5.37.0
  - @memberjunction/core@5.37.0
  - @memberjunction/core-entities@5.37.0
  - @memberjunction/actions-content-autotag@5.37.0
  - @memberjunction/ai-agent-manager@5.37.0
  - @memberjunction/ai-agents@5.37.0
  - @memberjunction/ai-engine-base@5.37.0
  - @memberjunction/database-designer-core@5.37.0
  - @memberjunction/computer-use-engine@5.37.0
  - @memberjunction/ai-reranker@5.37.0
  - @memberjunction/action-runtime-host@5.37.0
  - @memberjunction/content-autotagging@5.37.0
  - @memberjunction/core-entities-server@5.37.0
  - @memberjunction/messaging-adapters@5.37.0
  - @memberjunction/scheduling-engine@5.37.0
  - @memberjunction/templates@5.37.0
  - @memberjunction/testing-engine@5.37.0
  - @memberjunction/database-designer-actions@5.37.0
  - @memberjunction/actions-apollo@5.37.0
  - @memberjunction/actions-bizapps-accounting@5.37.0
  - @memberjunction/actions-bizapps-crm@5.37.0
  - @memberjunction/actions-bizapps-formbuilders@5.37.0
  - @memberjunction/actions-bizapps-lms@5.37.0
  - @memberjunction/actions-bizapps-social@5.37.0
  - @memberjunction/archiving-action@5.37.0
  - @memberjunction/integration-actions@5.37.0
  - @memberjunction/scheduling-actions@5.37.0
  - @memberjunction/tag-engine-base@5.37.0
  - @memberjunction/ai-recommendations-rex@5.37.0
  - @memberjunction/ai-vectors-memory@5.37.0
  - @memberjunction/ai-vectors-pinecone@5.37.0
  - @memberjunction/ai-vectors-qdrant@5.37.0
  - @memberjunction/ai-vectors-pgvector@5.37.0
  - @memberjunction/actions-base@5.37.0
  - @memberjunction/archiving-engine@5.37.0
  - @memberjunction/communication-types@5.37.0
  - @memberjunction/entity-communications-base@5.37.0
  - @memberjunction/communication-ms-graph@5.37.0
  - @memberjunction/communication-sendgrid@5.37.0
  - @memberjunction/doc-utils@5.37.0
  - @memberjunction/encryption@5.37.0
  - @memberjunction/integration-connectors@5.37.0
  - @memberjunction/integration-engine@5.37.0
  - @memberjunction/data-context-server@5.37.0
  - @memberjunction/queue@5.37.0
  - @memberjunction/storage@5.37.0
  - @memberjunction/scheduling-engine-base@5.37.0
  - @memberjunction/search-engine@5.37.0
  - @memberjunction/server-extensions-core@5.37.0
  - @memberjunction/geo-core@5.37.0
  - @memberjunction/ai-provider-bundle@5.37.0
  - @memberjunction/ai-anthropic@5.37.0
  - @memberjunction/ai-azure@5.37.0
  - @memberjunction/ai-bedrock@5.37.0
  - @memberjunction/ai-betty-bot@5.37.0
  - @memberjunction/ai-blackforestlabs@5.37.0
  - @memberjunction/ai-cerebras@5.37.0
  - @memberjunction/ai-cohere@5.37.0
  - @memberjunction/ai-elevenlabs@5.37.0
  - @memberjunction/ai-fireworks@5.37.0
  - @memberjunction/ai-gemini@5.37.0
  - @memberjunction/ai-groq@5.37.0
  - @memberjunction/ai-heygen@5.37.0
  - @memberjunction/ai-inception@5.37.0
  - @memberjunction/ai-lmstudio@5.37.0
  - @memberjunction/ai-llamacpp@5.37.0
  - @memberjunction/ai-local-embeddings@5.37.0
  - @memberjunction/ai-minimax@5.37.0
  - @memberjunction/ai-mistral@5.37.0
  - @memberjunction/ai-ollama@5.37.0
  - @memberjunction/ai-openai@5.37.0
  - @memberjunction/ai-openrouter@5.37.0
  - @memberjunction/ai-vertex@5.37.0
  - @memberjunction/ai-zhipu@5.37.0
  - @memberjunction/ai-xai@5.37.0

## 5.36.0

### Patch Changes

- 1c0fce9: Section 10 interior chrome pattern applied to every MJ Explorer left-rail shell (Admin × 4, AI Analytics, Knowledge Hub × 4, Testing Explorer, Database Designer, SQL Logging, Dev Tools inspectors, API Keys, App Roles). New shared primitives — `<mj-left-nav>` with optional tree support, two-row `<mj-page-header-interior>`, paired `<mj-page-body-interior>` — replace bespoke per-shell sidebar and chrome implementations across ~25 sub-pages. Chrome slot discipline audit standardizes tab-nav placement, `[meta]` badge content, and `[actions]` ordering across ~65 dashboards; two pre-existing bugs fixed along the way (nested `:has()` SyntaxError that silently hid the interior toolbar row, and an invisible page-header drop shadow).
- Updated dependencies [f29b7c0]
- Updated dependencies [e215af2]
- Updated dependencies [97270c7]
- Updated dependencies [91036ee]
- Updated dependencies [70fce34]
- Updated dependencies [4d16916]
  - @memberjunction/server@5.36.0
  - @memberjunction/codegen-lib@5.36.0
  - @memberjunction/integration-connectors@5.36.0
  - @memberjunction/core-actions@5.36.0
  - @memberjunction/core-entities@5.36.0
  - @memberjunction/core@5.36.0
  - @memberjunction/actions-content-autotag@5.36.0
  - @memberjunction/ai-agent-manager@5.36.0
  - @memberjunction/ai-agents@5.36.0
  - @memberjunction/ai-engine-base@5.36.0
  - @memberjunction/ai-core-plus@5.36.0
  - @memberjunction/database-designer-actions@5.36.0
  - @memberjunction/database-designer-core@5.36.0
  - @memberjunction/tag-engine-base@5.36.0
  - @memberjunction/computer-use-engine@5.36.0
  - @memberjunction/ai-recommendations-rex@5.36.0
  - @memberjunction/ai-reranker@5.36.0
  - @memberjunction/actions-apollo@5.36.0
  - @memberjunction/actions-base@5.36.0
  - @memberjunction/actions-bizapps-accounting@5.36.0
  - @memberjunction/actions-bizapps-crm@5.36.0
  - @memberjunction/actions-bizapps-formbuilders@5.36.0
  - @memberjunction/actions-bizapps-lms@5.36.0
  - @memberjunction/actions-bizapps-social@5.36.0
  - @memberjunction/actions@5.36.0
  - @memberjunction/action-runtime-host@5.36.0
  - @memberjunction/archiving-engine@5.36.0
  - @memberjunction/communication-types@5.36.0
  - @memberjunction/entity-communications-base@5.36.0
  - @memberjunction/communication-ms-graph@5.36.0
  - @memberjunction/communication-sendgrid@5.36.0
  - @memberjunction/content-autotagging@5.36.0
  - @memberjunction/doc-utils@5.36.0
  - @memberjunction/encryption@5.36.0
  - @memberjunction/integration-actions@5.36.0
  - @memberjunction/integration-engine@5.36.0
  - @memberjunction/core-entities-server@5.36.0
  - @memberjunction/queue@5.36.0
  - @memberjunction/storage@5.36.0
  - @memberjunction/messaging-adapters@5.36.0
  - @memberjunction/scheduling-actions@5.36.0
  - @memberjunction/scheduling-engine-base@5.36.0
  - @memberjunction/scheduling-engine@5.36.0
  - @memberjunction/search-engine@5.36.0
  - @memberjunction/templates@5.36.0
  - @memberjunction/testing-engine@5.36.0
  - @memberjunction/geo-core@5.36.0
  - @memberjunction/ai-vectors-memory@5.36.0
  - @memberjunction/ai-vectors-pinecone@5.36.0
  - @memberjunction/ai-vectors-qdrant@5.36.0
  - @memberjunction/ai-vectors-pgvector@5.36.0
  - @memberjunction/archiving-action@5.36.0
  - @memberjunction/data-context-server@5.36.0
  - @memberjunction/server-extensions-core@5.36.0
  - @memberjunction/ai-provider-bundle@5.36.0
  - @memberjunction/ai-anthropic@5.36.0
  - @memberjunction/ai-azure@5.36.0
  - @memberjunction/ai-bedrock@5.36.0
  - @memberjunction/ai-betty-bot@5.36.0
  - @memberjunction/ai-blackforestlabs@5.36.0
  - @memberjunction/ai-cerebras@5.36.0
  - @memberjunction/ai-cohere@5.36.0
  - @memberjunction/ai-elevenlabs@5.36.0
  - @memberjunction/ai-fireworks@5.36.0
  - @memberjunction/ai-gemini@5.36.0
  - @memberjunction/ai-groq@5.36.0
  - @memberjunction/ai-heygen@5.36.0
  - @memberjunction/ai-inception@5.36.0
  - @memberjunction/ai-lmstudio@5.36.0
  - @memberjunction/ai-llamacpp@5.36.0
  - @memberjunction/ai-local-embeddings@5.36.0
  - @memberjunction/ai-minimax@5.36.0
  - @memberjunction/ai-mistral@5.36.0
  - @memberjunction/ai-ollama@5.36.0
  - @memberjunction/ai-openai@5.36.0
  - @memberjunction/ai-openrouter@5.36.0
  - @memberjunction/ai-vertex@5.36.0
  - @memberjunction/ai-zhipu@5.36.0
  - @memberjunction/ai-xai@5.36.0

## 5.35.0

### Patch Changes

- c1f1cad: Add pluggable geocoding provider abstraction with Google, Geocod.io, and HERE implementations (expands GeoCodeSource enum and adds provider registry). Polish the Home dashboard pin empty state with a dismissible "Don't show this again" preference persisted via UserInfoEngine, and speed up the Add Pin panel by reading from cached DashboardEngine, UserViewEngine, QueryEngine, and ActionEngineBase singletons instead of firing fresh RunViews on every open, with background pre-warm on home load.
- Updated dependencies [6fa8e13]
- Updated dependencies [31f2a7f]
- Updated dependencies [c1f1cad]
- Updated dependencies [77e4782]
- Updated dependencies [32c4a02]
- Updated dependencies [7332992]
- Updated dependencies [9580189]
- Updated dependencies [e9d4b1c]
- Updated dependencies [207cba4]
- Updated dependencies [aedd4dc]
- Updated dependencies [c3f4154]
- Updated dependencies [ac4b9a5]
  - @memberjunction/core@5.35.0
  - @memberjunction/core-entities@5.35.0
  - @memberjunction/geo-core@5.35.0
  - @memberjunction/core-actions@5.35.0
  - @memberjunction/server@5.35.0
  - @memberjunction/ai-agents@5.35.0
  - @memberjunction/ai-core-plus@5.35.0
  - @memberjunction/core-entities-server@5.35.0
  - @memberjunction/codegen-lib@5.35.0
  - @memberjunction/ai-gemini@5.35.0
  - @memberjunction/ai-agent-manager@5.35.0
  - @memberjunction/ai-engine-base@5.35.0
  - @memberjunction/database-designer-actions@5.35.0
  - @memberjunction/database-designer-core@5.35.0
  - @memberjunction/tag-engine-base@5.35.0
  - @memberjunction/computer-use-engine@5.35.0
  - @memberjunction/ai-recommendations-rex@5.35.0
  - @memberjunction/ai-reranker@5.35.0
  - @memberjunction/ai-vectors-memory@5.35.0
  - @memberjunction/ai-vectors-pinecone@5.35.0
  - @memberjunction/ai-vectors-qdrant@5.35.0
  - @memberjunction/ai-vectors-pgvector@5.35.0
  - @memberjunction/actions-apollo@5.35.0
  - @memberjunction/actions-base@5.35.0
  - @memberjunction/actions-bizapps-accounting@5.35.0
  - @memberjunction/actions-bizapps-crm@5.35.0
  - @memberjunction/actions-bizapps-formbuilders@5.35.0
  - @memberjunction/actions-bizapps-lms@5.35.0
  - @memberjunction/actions-bizapps-social@5.35.0
  - @memberjunction/actions-content-autotag@5.35.0
  - @memberjunction/actions@5.35.0
  - @memberjunction/action-runtime-host@5.35.0
  - @memberjunction/archiving-action@5.35.0
  - @memberjunction/archiving-engine@5.35.0
  - @memberjunction/communication-types@5.35.0
  - @memberjunction/entity-communications-base@5.35.0
  - @memberjunction/communication-ms-graph@5.35.0
  - @memberjunction/communication-sendgrid@5.35.0
  - @memberjunction/content-autotagging@5.35.0
  - @memberjunction/doc-utils@5.35.0
  - @memberjunction/encryption@5.35.0
  - @memberjunction/integration-actions@5.35.0
  - @memberjunction/integration-connectors@5.35.0
  - @memberjunction/integration-engine@5.35.0
  - @memberjunction/data-context-server@5.35.0
  - @memberjunction/queue@5.35.0
  - @memberjunction/storage@5.35.0
  - @memberjunction/messaging-adapters@5.35.0
  - @memberjunction/scheduling-actions@5.35.0
  - @memberjunction/scheduling-engine-base@5.35.0
  - @memberjunction/scheduling-engine@5.35.0
  - @memberjunction/search-engine@5.35.0
  - @memberjunction/server-extensions-core@5.35.0
  - @memberjunction/templates@5.35.0
  - @memberjunction/testing-engine@5.35.0
  - @memberjunction/ai-provider-bundle@5.35.0
  - @memberjunction/ai-vertex@5.35.0
  - @memberjunction/ai-anthropic@5.35.0
  - @memberjunction/ai-azure@5.35.0
  - @memberjunction/ai-bedrock@5.35.0
  - @memberjunction/ai-betty-bot@5.35.0
  - @memberjunction/ai-blackforestlabs@5.35.0
  - @memberjunction/ai-cerebras@5.35.0
  - @memberjunction/ai-cohere@5.35.0
  - @memberjunction/ai-elevenlabs@5.35.0
  - @memberjunction/ai-fireworks@5.35.0
  - @memberjunction/ai-groq@5.35.0
  - @memberjunction/ai-heygen@5.35.0
  - @memberjunction/ai-inception@5.35.0
  - @memberjunction/ai-lmstudio@5.35.0
  - @memberjunction/ai-llamacpp@5.35.0
  - @memberjunction/ai-local-embeddings@5.35.0
  - @memberjunction/ai-minimax@5.35.0
  - @memberjunction/ai-mistral@5.35.0
  - @memberjunction/ai-ollama@5.35.0
  - @memberjunction/ai-openai@5.35.0
  - @memberjunction/ai-openrouter@5.35.0
  - @memberjunction/ai-zhipu@5.35.0
  - @memberjunction/ai-xai@5.35.0

## 5.34.1

### Patch Changes

- Updated dependencies [3a35358]
- Updated dependencies [8695f65]
- Updated dependencies [5abf790]
- Updated dependencies [16e799c]
  - @memberjunction/core@5.34.1
  - @memberjunction/server@5.34.1
  - @memberjunction/ai-agents@5.34.1
  - @memberjunction/ai-core-plus@5.34.1
  - @memberjunction/codegen-lib@5.34.1
  - @memberjunction/ai-agent-manager@5.34.1
  - @memberjunction/ai-engine-base@5.34.1
  - @memberjunction/database-designer-actions@5.34.1
  - @memberjunction/database-designer-core@5.34.1
  - @memberjunction/tag-engine-base@5.34.1
  - @memberjunction/computer-use-engine@5.34.1
  - @memberjunction/ai-recommendations-rex@5.34.1
  - @memberjunction/ai-reranker@5.34.1
  - @memberjunction/ai-vectors-memory@5.34.1
  - @memberjunction/ai-vectors-pinecone@5.34.1
  - @memberjunction/ai-vectors-qdrant@5.34.1
  - @memberjunction/ai-vectors-pgvector@5.34.1
  - @memberjunction/actions-apollo@5.34.1
  - @memberjunction/actions-base@5.34.1
  - @memberjunction/actions-bizapps-accounting@5.34.1
  - @memberjunction/actions-bizapps-crm@5.34.1
  - @memberjunction/actions-bizapps-formbuilders@5.34.1
  - @memberjunction/actions-bizapps-lms@5.34.1
  - @memberjunction/actions-bizapps-social@5.34.1
  - @memberjunction/actions-content-autotag@5.34.1
  - @memberjunction/core-actions@5.34.1
  - @memberjunction/actions@5.34.1
  - @memberjunction/action-runtime-host@5.34.1
  - @memberjunction/archiving-action@5.34.1
  - @memberjunction/archiving-engine@5.34.1
  - @memberjunction/communication-types@5.34.1
  - @memberjunction/entity-communications-base@5.34.1
  - @memberjunction/communication-ms-graph@5.34.1
  - @memberjunction/communication-sendgrid@5.34.1
  - @memberjunction/content-autotagging@5.34.1
  - @memberjunction/doc-utils@5.34.1
  - @memberjunction/encryption@5.34.1
  - @memberjunction/integration-actions@5.34.1
  - @memberjunction/integration-connectors@5.34.1
  - @memberjunction/integration-engine@5.34.1
  - @memberjunction/core-entities@5.34.1
  - @memberjunction/core-entities-server@5.34.1
  - @memberjunction/data-context-server@5.34.1
  - @memberjunction/queue@5.34.1
  - @memberjunction/storage@5.34.1
  - @memberjunction/messaging-adapters@5.34.1
  - @memberjunction/scheduling-actions@5.34.1
  - @memberjunction/scheduling-engine-base@5.34.1
  - @memberjunction/scheduling-engine@5.34.1
  - @memberjunction/search-engine@5.34.1
  - @memberjunction/server-extensions-core@5.34.1
  - @memberjunction/templates@5.34.1
  - @memberjunction/testing-engine@5.34.1
  - @memberjunction/ai-provider-bundle@5.34.1
  - @memberjunction/ai-anthropic@5.34.1
  - @memberjunction/ai-azure@5.34.1
  - @memberjunction/ai-bedrock@5.34.1
  - @memberjunction/ai-betty-bot@5.34.1
  - @memberjunction/ai-blackforestlabs@5.34.1
  - @memberjunction/ai-cerebras@5.34.1
  - @memberjunction/ai-cohere@5.34.1
  - @memberjunction/ai-elevenlabs@5.34.1
  - @memberjunction/ai-fireworks@5.34.1
  - @memberjunction/ai-gemini@5.34.1
  - @memberjunction/ai-groq@5.34.1
  - @memberjunction/ai-heygen@5.34.1
  - @memberjunction/ai-inception@5.34.1
  - @memberjunction/ai-lmstudio@5.34.1
  - @memberjunction/ai-llamacpp@5.34.1
  - @memberjunction/ai-local-embeddings@5.34.1
  - @memberjunction/ai-minimax@5.34.1
  - @memberjunction/ai-mistral@5.34.1
  - @memberjunction/ai-ollama@5.34.1
  - @memberjunction/ai-openai@5.34.1
  - @memberjunction/ai-openrouter@5.34.1
  - @memberjunction/ai-vertex@5.34.1
  - @memberjunction/ai-zhipu@5.34.1
  - @memberjunction/ai-xai@5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- Updated dependencies [9081314]
- Updated dependencies [4b8d9ed]
- Updated dependencies [7d8a0f9]
- Updated dependencies [003317f]
- Updated dependencies [5d6110f]
- Updated dependencies [0caffca]
- Updated dependencies [cfffb6d]
- Updated dependencies [1b258e6]
- Updated dependencies [e999e0d]
- Updated dependencies [7ccaf70]
- Updated dependencies [ae5cfbd]
- Updated dependencies [6d8ee1a]
- Updated dependencies [8dad9c5]
- Updated dependencies [72cb92e]
  - @memberjunction/server@5.34.0
  - @memberjunction/core-entities-server@5.34.0
  - @memberjunction/ai-agent-manager@5.34.0
  - @memberjunction/ai-agents@5.34.0
  - @memberjunction/ai-engine-base@5.34.0
  - @memberjunction/ai-core-plus@5.34.0
  - @memberjunction/database-designer-actions@5.34.0
  - @memberjunction/database-designer-core@5.34.0
  - @memberjunction/tag-engine-base@5.34.0
  - @memberjunction/computer-use-engine@5.34.0
  - @memberjunction/ai-azure@5.34.0
  - @memberjunction/ai-bedrock@5.34.0
  - @memberjunction/ai-betty-bot@5.34.0
  - @memberjunction/ai-blackforestlabs@5.34.0
  - @memberjunction/ai-provider-bundle@5.34.0
  - @memberjunction/ai-cerebras@5.34.0
  - @memberjunction/ai-cohere@5.34.0
  - @memberjunction/ai-elevenlabs@5.34.0
  - @memberjunction/ai-fireworks@5.34.0
  - @memberjunction/ai-groq@5.34.0
  - @memberjunction/ai-heygen@5.34.0
  - @memberjunction/ai-inception@5.34.0
  - @memberjunction/ai-lmstudio@5.34.0
  - @memberjunction/ai-llamacpp@5.34.0
  - @memberjunction/ai-local-embeddings@5.34.0
  - @memberjunction/ai-minimax@5.34.0
  - @memberjunction/ai-ollama@5.34.0
  - @memberjunction/ai-openrouter@5.34.0
  - @memberjunction/ai-recommendations-rex@5.34.0
  - @memberjunction/ai-vertex@5.34.0
  - @memberjunction/ai-zhipu@5.34.0
  - @memberjunction/ai-xai@5.34.0
  - @memberjunction/ai-reranker@5.34.0
  - @memberjunction/ai-vectors-memory@5.34.0
  - @memberjunction/ai-vectors-pinecone@5.34.0
  - @memberjunction/ai-vectors-qdrant@5.34.0
  - @memberjunction/ai-vectors-pgvector@5.34.0
  - @memberjunction/actions-apollo@5.34.0
  - @memberjunction/actions-base@5.34.0
  - @memberjunction/actions-bizapps-accounting@5.34.0
  - @memberjunction/actions-bizapps-crm@5.34.0
  - @memberjunction/actions-bizapps-formbuilders@5.34.0
  - @memberjunction/actions-bizapps-lms@5.34.0
  - @memberjunction/actions-bizapps-social@5.34.0
  - @memberjunction/actions-content-autotag@5.34.0
  - @memberjunction/core-actions@5.34.0
  - @memberjunction/actions@5.34.0
  - @memberjunction/action-runtime-host@5.34.0
  - @memberjunction/archiving-action@5.34.0
  - @memberjunction/archiving-engine@5.34.0
  - @memberjunction/codegen-lib@5.34.0
  - @memberjunction/communication-types@5.34.0
  - @memberjunction/entity-communications-base@5.34.0
  - @memberjunction/communication-sendgrid@5.34.0
  - @memberjunction/content-autotagging@5.34.0
  - @memberjunction/doc-utils@5.34.0
  - @memberjunction/encryption@5.34.0
  - @memberjunction/integration-actions@5.34.0
  - @memberjunction/integration-connectors@5.34.0
  - @memberjunction/integration-engine@5.34.0
  - @memberjunction/data-context-server@5.34.0
  - @memberjunction/storage@5.34.0
  - @memberjunction/messaging-adapters@5.34.0
  - @memberjunction/scheduling-actions@5.34.0
  - @memberjunction/scheduling-engine-base@5.34.0
  - @memberjunction/scheduling-engine@5.34.0
  - @memberjunction/search-engine@5.34.0
  - @memberjunction/server-extensions-core@5.34.0
  - @memberjunction/templates@5.34.0
  - @memberjunction/testing-engine@5.34.0
  - @memberjunction/core@5.34.0
  - @memberjunction/core-entities@5.34.0
  - @memberjunction/communication-ms-graph@5.34.0
  - @memberjunction/queue@5.34.0
  - @memberjunction/ai-anthropic@5.34.0
  - @memberjunction/ai-gemini@5.34.0
  - @memberjunction/ai-mistral@5.34.0
  - @memberjunction/ai-openai@5.34.0

## 5.33.0

### Patch Changes

- Updated dependencies [95eb27e]
- Updated dependencies [8836d2d]
- Updated dependencies [74b0be0]
- Updated dependencies [5cc5326]
- Updated dependencies [312fcee]
- Updated dependencies [af7180f]
- Updated dependencies [7e4957d]
- Updated dependencies [c8039b3]
- Updated dependencies [b0329f6]
  - @memberjunction/core@5.33.0
  - @memberjunction/codegen-lib@5.33.0
  - @memberjunction/server@5.33.0
  - @memberjunction/core-entities-server@5.33.0
  - @memberjunction/core-actions@5.33.0
  - @memberjunction/search-engine@5.33.0
  - @memberjunction/ai-agent-manager@5.33.0
  - @memberjunction/ai-agents@5.33.0
  - @memberjunction/ai-engine-base@5.33.0
  - @memberjunction/ai-core-plus@5.33.0
  - @memberjunction/database-designer-actions@5.33.0
  - @memberjunction/database-designer-core@5.33.0
  - @memberjunction/tag-engine-base@5.33.0
  - @memberjunction/computer-use-engine@5.33.0
  - @memberjunction/ai-recommendations-rex@5.33.0
  - @memberjunction/ai-reranker@5.33.0
  - @memberjunction/ai-vectors-pinecone@5.33.0
  - @memberjunction/ai-vectors-qdrant@5.33.0
  - @memberjunction/ai-vectors-pgvector@5.33.0
  - @memberjunction/actions-apollo@5.33.0
  - @memberjunction/actions-base@5.33.0
  - @memberjunction/actions-bizapps-accounting@5.33.0
  - @memberjunction/actions-bizapps-crm@5.33.0
  - @memberjunction/actions-bizapps-formbuilders@5.33.0
  - @memberjunction/actions-bizapps-lms@5.33.0
  - @memberjunction/actions-bizapps-social@5.33.0
  - @memberjunction/actions-content-autotag@5.33.0
  - @memberjunction/actions@5.33.0
  - @memberjunction/action-runtime-host@5.33.0
  - @memberjunction/archiving-action@5.33.0
  - @memberjunction/archiving-engine@5.33.0
  - @memberjunction/communication-types@5.33.0
  - @memberjunction/entity-communications-base@5.33.0
  - @memberjunction/communication-ms-graph@5.33.0
  - @memberjunction/communication-sendgrid@5.33.0
  - @memberjunction/content-autotagging@5.33.0
  - @memberjunction/doc-utils@5.33.0
  - @memberjunction/encryption@5.33.0
  - @memberjunction/integration-actions@5.33.0
  - @memberjunction/integration-connectors@5.33.0
  - @memberjunction/integration-engine@5.33.0
  - @memberjunction/core-entities@5.33.0
  - @memberjunction/data-context-server@5.33.0
  - @memberjunction/queue@5.33.0
  - @memberjunction/storage@5.33.0
  - @memberjunction/messaging-adapters@5.33.0
  - @memberjunction/scheduling-actions@5.33.0
  - @memberjunction/scheduling-engine-base@5.33.0
  - @memberjunction/scheduling-engine@5.33.0
  - @memberjunction/server-extensions-core@5.33.0
  - @memberjunction/templates@5.33.0
  - @memberjunction/testing-engine@5.33.0
  - @memberjunction/ai-anthropic@5.33.0
  - @memberjunction/ai-azure@5.33.0
  - @memberjunction/ai-bedrock@5.33.0
  - @memberjunction/ai-betty-bot@5.33.0
  - @memberjunction/ai-blackforestlabs@5.33.0
  - @memberjunction/ai-cerebras@5.33.0
  - @memberjunction/ai-cohere@5.33.0
  - @memberjunction/ai-elevenlabs@5.33.0
  - @memberjunction/ai-fireworks@5.33.0
  - @memberjunction/ai-gemini@5.33.0
  - @memberjunction/ai-groq@5.33.0
  - @memberjunction/ai-heygen@5.33.0
  - @memberjunction/ai-inception@5.33.0
  - @memberjunction/ai-lmstudio@5.33.0
  - @memberjunction/ai-llamacpp@5.33.0
  - @memberjunction/ai-local-embeddings@5.33.0
  - @memberjunction/ai-minimax@5.33.0
  - @memberjunction/ai-mistral@5.33.0
  - @memberjunction/ai-ollama@5.33.0
  - @memberjunction/ai-openai@5.33.0
  - @memberjunction/ai-openrouter@5.33.0
  - @memberjunction/ai-vertex@5.33.0
  - @memberjunction/ai-zhipu@5.33.0
  - @memberjunction/ai-xai@5.33.0
  - @memberjunction/ai-provider-bundle@5.33.0

## 5.32.0

### Patch Changes

- Updated dependencies [26ee07c]
- Updated dependencies [a7e8b3b]
- Updated dependencies [b9c67ac]
- Updated dependencies [ef8f900]
  - @memberjunction/actions-content-autotag@5.32.0
  - @memberjunction/scheduling-engine@5.32.0
  - @memberjunction/core@5.32.0
  - @memberjunction/core-actions@5.32.0
  - @memberjunction/codegen-lib@5.32.0
  - @memberjunction/server@5.32.0
  - @memberjunction/ai-agent-manager@5.32.0
  - @memberjunction/ai-agents@5.32.0
  - @memberjunction/ai-engine-base@5.32.0
  - @memberjunction/ai-core-plus@5.32.0
  - @memberjunction/database-designer-actions@5.32.0
  - @memberjunction/database-designer-core@5.32.0
  - @memberjunction/tag-engine-base@5.32.0
  - @memberjunction/computer-use-engine@5.32.0
  - @memberjunction/ai-recommendations-rex@5.32.0
  - @memberjunction/ai-reranker@5.32.0
  - @memberjunction/ai-vectors-pinecone@5.32.0
  - @memberjunction/ai-vectors-qdrant@5.32.0
  - @memberjunction/ai-vectors-pgvector@5.32.0
  - @memberjunction/actions-apollo@5.32.0
  - @memberjunction/actions-base@5.32.0
  - @memberjunction/actions-bizapps-accounting@5.32.0
  - @memberjunction/actions-bizapps-crm@5.32.0
  - @memberjunction/actions-bizapps-formbuilders@5.32.0
  - @memberjunction/actions-bizapps-lms@5.32.0
  - @memberjunction/actions-bizapps-social@5.32.0
  - @memberjunction/actions@5.32.0
  - @memberjunction/action-runtime-host@5.32.0
  - @memberjunction/archiving-action@5.32.0
  - @memberjunction/archiving-engine@5.32.0
  - @memberjunction/communication-types@5.32.0
  - @memberjunction/entity-communications-base@5.32.0
  - @memberjunction/communication-ms-graph@5.32.0
  - @memberjunction/communication-sendgrid@5.32.0
  - @memberjunction/content-autotagging@5.32.0
  - @memberjunction/doc-utils@5.32.0
  - @memberjunction/encryption@5.32.0
  - @memberjunction/integration-actions@5.32.0
  - @memberjunction/integration-connectors@5.32.0
  - @memberjunction/integration-engine@5.32.0
  - @memberjunction/core-entities@5.32.0
  - @memberjunction/core-entities-server@5.32.0
  - @memberjunction/data-context-server@5.32.0
  - @memberjunction/queue@5.32.0
  - @memberjunction/storage@5.32.0
  - @memberjunction/messaging-adapters@5.32.0
  - @memberjunction/scheduling-actions@5.32.0
  - @memberjunction/scheduling-engine-base@5.32.0
  - @memberjunction/search-engine@5.32.0
  - @memberjunction/server-extensions-core@5.32.0
  - @memberjunction/templates@5.32.0
  - @memberjunction/testing-engine@5.32.0
  - @memberjunction/ai-provider-bundle@5.32.0
  - @memberjunction/ai-anthropic@5.32.0
  - @memberjunction/ai-azure@5.32.0
  - @memberjunction/ai-bedrock@5.32.0
  - @memberjunction/ai-betty-bot@5.32.0
  - @memberjunction/ai-blackforestlabs@5.32.0
  - @memberjunction/ai-cerebras@5.32.0
  - @memberjunction/ai-cohere@5.32.0
  - @memberjunction/ai-elevenlabs@5.32.0
  - @memberjunction/ai-fireworks@5.32.0
  - @memberjunction/ai-gemini@5.32.0
  - @memberjunction/ai-groq@5.32.0
  - @memberjunction/ai-heygen@5.32.0
  - @memberjunction/ai-inception@5.32.0
  - @memberjunction/ai-lmstudio@5.32.0
  - @memberjunction/ai-llamacpp@5.32.0
  - @memberjunction/ai-local-embeddings@5.32.0
  - @memberjunction/ai-minimax@5.32.0
  - @memberjunction/ai-mistral@5.32.0
  - @memberjunction/ai-ollama@5.32.0
  - @memberjunction/ai-openai@5.32.0
  - @memberjunction/ai-openrouter@5.32.0
  - @memberjunction/ai-vertex@5.32.0
  - @memberjunction/ai-zhipu@5.32.0
  - @memberjunction/ai-xai@5.32.0

## 5.31.0

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- Updated dependencies [fc8b9b8]
- Updated dependencies [cde4d2c]
- Updated dependencies [7ed7a4b]
- Updated dependencies [9457655]
- Updated dependencies [60e7541]
- Updated dependencies [28beaa4]
- Updated dependencies [18be074]
- Updated dependencies [17b8087]
- Updated dependencies [6779c1e]
- Updated dependencies [3c5176f]
- Updated dependencies [e545a51]
- Updated dependencies [132ce24]
- Updated dependencies [de34786]
- Updated dependencies [5db36d9]
  - @memberjunction/core-entities@5.31.0
  - @memberjunction/core-entities-server@5.31.0
  - @memberjunction/tag-engine-base@5.31.0
  - @memberjunction/content-autotagging@5.31.0
  - @memberjunction/server@5.31.0
  - @memberjunction/ai-agent-manager@5.31.0
  - @memberjunction/ai-agents@5.31.0
  - @memberjunction/ai-engine-base@5.31.0
  - @memberjunction/ai-core-plus@5.31.0
  - @memberjunction/computer-use-engine@5.31.0
  - @memberjunction/ai-anthropic@5.31.0
  - @memberjunction/ai-azure@5.31.0
  - @memberjunction/ai-bedrock@5.31.0
  - @memberjunction/ai-betty-bot@5.31.0
  - @memberjunction/ai-blackforestlabs@5.31.0
  - @memberjunction/ai-provider-bundle@5.31.0
  - @memberjunction/ai-cerebras@5.31.0
  - @memberjunction/ai-cohere@5.31.0
  - @memberjunction/ai-elevenlabs@5.31.0
  - @memberjunction/ai-fireworks@5.31.0
  - @memberjunction/ai-gemini@5.31.0
  - @memberjunction/ai-groq@5.31.0
  - @memberjunction/ai-heygen@5.31.0
  - @memberjunction/ai-inception@5.31.0
  - @memberjunction/ai-lmstudio@5.31.0
  - @memberjunction/ai-llamacpp@5.31.0
  - @memberjunction/ai-local-embeddings@5.31.0
  - @memberjunction/ai-minimax@5.31.0
  - @memberjunction/ai-mistral@5.31.0
  - @memberjunction/ai-ollama@5.31.0
  - @memberjunction/ai-openai@5.31.0
  - @memberjunction/ai-openrouter@5.31.0
  - @memberjunction/ai-recommendations-rex@5.31.0
  - @memberjunction/ai-vertex@5.31.0
  - @memberjunction/ai-zhipu@5.31.0
  - @memberjunction/ai-xai@5.31.0
  - @memberjunction/ai-reranker@5.31.0
  - @memberjunction/ai-vectors-pinecone@5.31.0
  - @memberjunction/ai-vectors-qdrant@5.31.0
  - @memberjunction/ai-vectors-pgvector@5.31.0
  - @memberjunction/actions-apollo@5.31.0
  - @memberjunction/actions-base@5.31.0
  - @memberjunction/actions-bizapps-accounting@5.31.0
  - @memberjunction/actions-bizapps-crm@5.31.0
  - @memberjunction/actions-bizapps-formbuilders@5.31.0
  - @memberjunction/actions-bizapps-lms@5.31.0
  - @memberjunction/actions-bizapps-social@5.31.0
  - @memberjunction/actions-content-autotag@5.31.0
  - @memberjunction/core-actions@5.31.0
  - @memberjunction/actions@5.31.0
  - @memberjunction/action-runtime-host@5.31.0
  - @memberjunction/archiving-action@5.31.0
  - @memberjunction/archiving-engine@5.31.0
  - @memberjunction/codegen-lib@5.31.0
  - @memberjunction/communication-types@5.31.0
  - @memberjunction/entity-communications-base@5.31.0
  - @memberjunction/communication-ms-graph@5.31.0
  - @memberjunction/communication-sendgrid@5.31.0
  - @memberjunction/doc-utils@5.31.0
  - @memberjunction/encryption@5.31.0
  - @memberjunction/integration-actions@5.31.0
  - @memberjunction/integration-connectors@5.31.0
  - @memberjunction/integration-engine@5.31.0
  - @memberjunction/core@5.31.0
  - @memberjunction/data-context-server@5.31.0
  - @memberjunction/queue@5.31.0
  - @memberjunction/storage@5.31.0
  - @memberjunction/messaging-adapters@5.31.0
  - @memberjunction/scheduling-actions@5.31.0
  - @memberjunction/scheduling-engine-base@5.31.0
  - @memberjunction/scheduling-engine@5.31.0
  - @memberjunction/search-engine@5.31.0
  - @memberjunction/server-extensions-core@5.31.0
  - @memberjunction/templates@5.31.0
  - @memberjunction/testing-engine@5.31.0
  - @memberjunction/database-designer-actions@5.31.0
  - @memberjunction/database-designer-core@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/ai-agent-manager@5.30.1
- @memberjunction/ai-agents@5.30.1
- @memberjunction/ai-engine-base@5.30.1
- @memberjunction/ai-core-plus@5.30.1
- @memberjunction/tag-engine-base@5.30.1
- @memberjunction/computer-use-engine@5.30.1
- @memberjunction/ai-anthropic@5.30.1
- @memberjunction/ai-azure@5.30.1
- @memberjunction/ai-bedrock@5.30.1
- @memberjunction/ai-betty-bot@5.30.1
- @memberjunction/ai-blackforestlabs@5.30.1
- @memberjunction/ai-provider-bundle@5.30.1
- @memberjunction/ai-cerebras@5.30.1
- @memberjunction/ai-cohere@5.30.1
- @memberjunction/ai-elevenlabs@5.30.1
- @memberjunction/ai-fireworks@5.30.1
- @memberjunction/ai-gemini@5.30.1
- @memberjunction/ai-groq@5.30.1
- @memberjunction/ai-heygen@5.30.1
- @memberjunction/ai-inception@5.30.1
- @memberjunction/ai-lmstudio@5.30.1
- @memberjunction/ai-llamacpp@5.30.1
- @memberjunction/ai-local-embeddings@5.30.1
- @memberjunction/ai-minimax@5.30.1
- @memberjunction/ai-mistral@5.30.1
- @memberjunction/ai-ollama@5.30.1
- @memberjunction/ai-openai@5.30.1
- @memberjunction/ai-openrouter@5.30.1
- @memberjunction/ai-recommendations-rex@5.30.1
- @memberjunction/ai-vertex@5.30.1
- @memberjunction/ai-zhipu@5.30.1
- @memberjunction/ai-xai@5.30.1
- @memberjunction/ai-reranker@5.30.1
- @memberjunction/ai-vectors-pinecone@5.30.1
- @memberjunction/ai-vectors-qdrant@5.30.1
- @memberjunction/ai-vectors-pgvector@5.30.1
- @memberjunction/actions-apollo@5.30.1
- @memberjunction/actions-base@5.30.1
- @memberjunction/actions-bizapps-accounting@5.30.1
- @memberjunction/actions-bizapps-crm@5.30.1
- @memberjunction/actions-bizapps-formbuilders@5.30.1
- @memberjunction/actions-bizapps-lms@5.30.1
- @memberjunction/actions-bizapps-social@5.30.1
- @memberjunction/actions-content-autotag@5.30.1
- @memberjunction/core-actions@5.30.1
- @memberjunction/actions@5.30.1
- @memberjunction/action-runtime-host@5.30.1
- @memberjunction/archiving-action@5.30.1
- @memberjunction/archiving-engine@5.30.1
- @memberjunction/codegen-lib@5.30.1
- @memberjunction/communication-types@5.30.1
- @memberjunction/entity-communications-base@5.30.1
- @memberjunction/communication-ms-graph@5.30.1
- @memberjunction/communication-sendgrid@5.30.1
- @memberjunction/content-autotagging@5.30.1
- @memberjunction/doc-utils@5.30.1
- @memberjunction/encryption@5.30.1
- @memberjunction/integration-actions@5.30.1
- @memberjunction/integration-connectors@5.30.1
- @memberjunction/integration-engine@5.30.1
- @memberjunction/core@5.30.1
- @memberjunction/core-entities@5.30.1
- @memberjunction/core-entities-server@5.30.1
- @memberjunction/data-context-server@5.30.1
- @memberjunction/queue@5.30.1
- @memberjunction/server@5.30.1
- @memberjunction/storage@5.30.1
- @memberjunction/messaging-adapters@5.30.1
- @memberjunction/scheduling-actions@5.30.1
- @memberjunction/scheduling-engine-base@5.30.1
- @memberjunction/scheduling-engine@5.30.1
- @memberjunction/search-engine@5.30.1
- @memberjunction/server-extensions-core@5.30.1
- @memberjunction/templates@5.30.1
- @memberjunction/testing-engine@5.30.1

## 5.30.0

### Minor Changes

- 4729398: Runtime Actions — Phase 1 complete. Introduces `Action.Type='Runtime'`, a new action type where agents dynamically generate, test, and persist JavaScript actions that execute in MJ's isolated-vm sandbox with a permissioned bridge to metadata, views, queries, entity CRUD, other actions, agents, and AI prompts. Ships the v5.29.x migration (new `RuntimeActionConfiguration`, universal `MaxExecutionTimeMS`, and `CreatedByAgentID` columns on `Action`), the JSONType-authored config interface, the Zod validator with drift detection, the bidirectional IPC bridge in WorkerPool, the full `utilities.*` handler surface, the ActionSmith meta-agent with `Create Runtime Action` / `Test Runtime Action` helpers, Agent Manager wiring, the generic `Execute Agent` action, and Runtime-aware approval UI enhancements. Minor bumps across all touched packages because the schema migration + metadata records are coupled surface changes.

### Patch Changes

- 366e646: Refactor component linter: extract rules into self-registering individual files, then consolidate overlapping rules from 63 down to 55 (including merging 10 RunView/RunQuery rules into 3). Add search utility validation rules, improve render-loop detection with rate-of-growth analysis, fix variable reference resolution in RunQuery parameters, and fix @babel/traverse ESM default imports. Enhance TypeInferenceEngine with useState/callback/setState type propagation, implement 3-tier metadata fallback (spec → registry → skip-with-warning), and add individual-test-per-fixture for clear regression debugging. Includes architecture documentation updates.
- c199f3b: Phase 2 of the unified permissions architecture: introduces the `IPermissionProvider` interface with 9 domain providers (Entity, Application Role, Dashboard, Resource, Artifact, AI Agent, Collection, Query, Access Control Rule) aggregated by a new `PermissionEngine` singleton, adds explicit Allow/Deny support to `EntityPermission`, and ships the Permissions admin dashboard. Includes migrations for the Permission Domain catalog, EntityPermission.Type column, Dashboard FK cascade delete, ResourcePermission.SharedByUserID, and UI role permission fixes.
- Updated dependencies [8980b38]
- Updated dependencies [c2c5892]
- Updated dependencies [e7e6bf5]
- Updated dependencies [68bf87f]
- Updated dependencies [70c054d]
- Updated dependencies [963f2df]
- Updated dependencies [4729398]
- Updated dependencies [9154ac7]
- Updated dependencies [fe35537]
- Updated dependencies [4e2da93]
- Updated dependencies [b1f32a4]
- Updated dependencies [c199f3b]
- Updated dependencies [216ddc3]
  - @memberjunction/codegen-lib@5.30.0
  - @memberjunction/ai-agents@5.30.0
  - @memberjunction/core-entities@5.30.0
  - @memberjunction/core-entities-server@5.30.0
  - @memberjunction/server@5.30.0
  - @memberjunction/integration-connectors@5.30.0
  - @memberjunction/core@5.30.0
  - @memberjunction/ai-llamacpp@5.30.0
  - @memberjunction/ai-provider-bundle@5.30.0
  - @memberjunction/actions-base@5.30.0
  - @memberjunction/actions@5.30.0
  - @memberjunction/core-actions@5.30.0
  - @memberjunction/ai-core-plus@5.30.0
  - @memberjunction/integration-engine@5.30.0
  - @memberjunction/ai-inception@5.30.0
  - @memberjunction/ai-engine-base@5.30.0
  - @memberjunction/communication-sendgrid@5.30.0
  - @memberjunction/encryption@5.30.0
  - @memberjunction/ai-agent-manager@5.30.0
  - @memberjunction/action-runtime-host@5.30.0
  - @memberjunction/messaging-adapters@5.30.0
  - @memberjunction/scheduling-engine@5.30.0
  - @memberjunction/testing-engine@5.30.0
  - @memberjunction/computer-use-engine@5.30.0
  - @memberjunction/ai-reranker@5.30.0
  - @memberjunction/ai-vectors-pinecone@5.30.0
  - @memberjunction/communication-ms-graph@5.30.0
  - @memberjunction/content-autotagging@5.30.0
  - @memberjunction/queue@5.30.0
  - @memberjunction/search-engine@5.30.0
  - @memberjunction/templates@5.30.0
  - @memberjunction/tag-engine-base@5.30.0
  - @memberjunction/ai-recommendations-rex@5.30.0
  - @memberjunction/actions-apollo@5.30.0
  - @memberjunction/actions-bizapps-accounting@5.30.0
  - @memberjunction/actions-bizapps-crm@5.30.0
  - @memberjunction/actions-bizapps-formbuilders@5.30.0
  - @memberjunction/actions-bizapps-lms@5.30.0
  - @memberjunction/actions-bizapps-social@5.30.0
  - @memberjunction/actions-content-autotag@5.30.0
  - @memberjunction/archiving-engine@5.30.0
  - @memberjunction/communication-types@5.30.0
  - @memberjunction/entity-communications-base@5.30.0
  - @memberjunction/doc-utils@5.30.0
  - @memberjunction/integration-actions@5.30.0
  - @memberjunction/storage@5.30.0
  - @memberjunction/scheduling-actions@5.30.0
  - @memberjunction/scheduling-engine-base@5.30.0
  - @memberjunction/ai-vectors-qdrant@5.30.0
  - @memberjunction/ai-vectors-pgvector@5.30.0
  - @memberjunction/archiving-action@5.30.0
  - @memberjunction/data-context-server@5.30.0
  - @memberjunction/server-extensions-core@5.30.0
  - @memberjunction/ai-anthropic@5.30.0
  - @memberjunction/ai-azure@5.30.0
  - @memberjunction/ai-bedrock@5.30.0
  - @memberjunction/ai-betty-bot@5.30.0
  - @memberjunction/ai-blackforestlabs@5.30.0
  - @memberjunction/ai-cerebras@5.30.0
  - @memberjunction/ai-cohere@5.30.0
  - @memberjunction/ai-elevenlabs@5.30.0
  - @memberjunction/ai-fireworks@5.30.0
  - @memberjunction/ai-gemini@5.30.0
  - @memberjunction/ai-groq@5.30.0
  - @memberjunction/ai-heygen@5.30.0
  - @memberjunction/ai-lmstudio@5.30.0
  - @memberjunction/ai-local-embeddings@5.30.0
  - @memberjunction/ai-minimax@5.30.0
  - @memberjunction/ai-mistral@5.30.0
  - @memberjunction/ai-ollama@5.30.0
  - @memberjunction/ai-openai@5.30.0
  - @memberjunction/ai-openrouter@5.30.0
  - @memberjunction/ai-vertex@5.30.0
  - @memberjunction/ai-zhipu@5.30.0
  - @memberjunction/ai-xai@5.30.0

## 5.29.0

### Patch Changes

- 5c7a57f: Add in-app feedback system with mj-dialog UI, GitHub App authentication for issue creation, and shell header integration. Feedback submissions create formatted GitHub issues with labels, severity, environment info, and browser details.
- Updated dependencies [1b0e04f]
- Updated dependencies [5c7a57f]
- Updated dependencies [e02e24e]
- Updated dependencies [bc0b6b3]
- Updated dependencies [5585961]
- Updated dependencies [7006276]
- Updated dependencies [90a0fec]
- Updated dependencies [98bad3a]
  - @memberjunction/archiving-engine@5.29.0
  - @memberjunction/archiving-action@5.29.0
  - @memberjunction/server@5.29.0
  - @memberjunction/core@5.29.0
  - @memberjunction/core-entities-server@5.29.0
  - @memberjunction/codegen-lib@5.29.0
  - @memberjunction/core-entities@5.29.0
  - @memberjunction/ai-agent-manager@5.29.0
  - @memberjunction/ai-agents@5.29.0
  - @memberjunction/ai-engine-base@5.29.0
  - @memberjunction/ai-core-plus@5.29.0
  - @memberjunction/tag-engine-base@5.29.0
  - @memberjunction/computer-use-engine@5.29.0
  - @memberjunction/ai-recommendations-rex@5.29.0
  - @memberjunction/ai-reranker@5.29.0
  - @memberjunction/ai-vectors-pinecone@5.29.0
  - @memberjunction/ai-vectors-qdrant@5.29.0
  - @memberjunction/ai-vectors-pgvector@5.29.0
  - @memberjunction/actions-apollo@5.29.0
  - @memberjunction/actions-base@5.29.0
  - @memberjunction/actions-bizapps-accounting@5.29.0
  - @memberjunction/actions-bizapps-crm@5.29.0
  - @memberjunction/actions-bizapps-formbuilders@5.29.0
  - @memberjunction/actions-bizapps-lms@5.29.0
  - @memberjunction/actions-bizapps-social@5.29.0
  - @memberjunction/actions-content-autotag@5.29.0
  - @memberjunction/core-actions@5.29.0
  - @memberjunction/actions@5.29.0
  - @memberjunction/communication-types@5.29.0
  - @memberjunction/entity-communications-base@5.29.0
  - @memberjunction/communication-ms-graph@5.29.0
  - @memberjunction/communication-sendgrid@5.29.0
  - @memberjunction/content-autotagging@5.29.0
  - @memberjunction/doc-utils@5.29.0
  - @memberjunction/encryption@5.29.0
  - @memberjunction/integration-actions@5.29.0
  - @memberjunction/integration-connectors@5.29.0
  - @memberjunction/integration-engine@5.29.0
  - @memberjunction/data-context-server@5.29.0
  - @memberjunction/queue@5.29.0
  - @memberjunction/storage@5.29.0
  - @memberjunction/messaging-adapters@5.29.0
  - @memberjunction/scheduling-actions@5.29.0
  - @memberjunction/scheduling-engine-base@5.29.0
  - @memberjunction/scheduling-engine@5.29.0
  - @memberjunction/search-engine@5.29.0
  - @memberjunction/server-extensions-core@5.29.0
  - @memberjunction/templates@5.29.0
  - @memberjunction/testing-engine@5.29.0
  - @memberjunction/ai-provider-bundle@5.29.0
  - @memberjunction/ai-anthropic@5.29.0
  - @memberjunction/ai-azure@5.29.0
  - @memberjunction/ai-bedrock@5.29.0
  - @memberjunction/ai-betty-bot@5.29.0
  - @memberjunction/ai-blackforestlabs@5.29.0
  - @memberjunction/ai-cerebras@5.29.0
  - @memberjunction/ai-cohere@5.29.0
  - @memberjunction/ai-elevenlabs@5.29.0
  - @memberjunction/ai-fireworks@5.29.0
  - @memberjunction/ai-gemini@5.29.0
  - @memberjunction/ai-groq@5.29.0
  - @memberjunction/ai-heygen@5.29.0
  - @memberjunction/ai-lmstudio@5.29.0
  - @memberjunction/ai-local-embeddings@5.29.0
  - @memberjunction/ai-minimax@5.29.0
  - @memberjunction/ai-mistral@5.29.0
  - @memberjunction/ai-ollama@5.29.0
  - @memberjunction/ai-openai@5.29.0
  - @memberjunction/ai-openrouter@5.29.0
  - @memberjunction/ai-vertex@5.29.0
  - @memberjunction/ai-zhipu@5.29.0
  - @memberjunction/ai-xai@5.29.0

## 5.28.0

### Patch Changes

- Updated dependencies [0779734]
- Updated dependencies [1d62875]
- Updated dependencies [115e4da]
  - @memberjunction/codegen-lib@5.28.0
  - @memberjunction/integration-engine@5.28.0
  - @memberjunction/integration-connectors@5.28.0
  - @memberjunction/server@5.28.0
  - @memberjunction/core@5.28.0
  - @memberjunction/core-entities@5.28.0
  - @memberjunction/core-actions@5.28.0
  - @memberjunction/integration-actions@5.28.0
  - @memberjunction/scheduling-engine@5.28.0
  - @memberjunction/ai-agents@5.28.0
  - @memberjunction/computer-use-engine@5.28.0
  - @memberjunction/ai-reranker@5.28.0
  - @memberjunction/actions@5.28.0
  - @memberjunction/content-autotagging@5.28.0
  - @memberjunction/core-entities-server@5.28.0
  - @memberjunction/testing-engine@5.28.0
  - @memberjunction/ai-agent-manager@5.28.0
  - @memberjunction/ai-engine-base@5.28.0
  - @memberjunction/ai-core-plus@5.28.0
  - @memberjunction/tag-engine-base@5.28.0
  - @memberjunction/ai-recommendations-rex@5.28.0
  - @memberjunction/ai-vectors-pinecone@5.28.0
  - @memberjunction/ai-vectors-qdrant@5.28.0
  - @memberjunction/ai-vectors-pgvector@5.28.0
  - @memberjunction/actions-apollo@5.28.0
  - @memberjunction/actions-base@5.28.0
  - @memberjunction/actions-bizapps-accounting@5.28.0
  - @memberjunction/actions-bizapps-crm@5.28.0
  - @memberjunction/actions-bizapps-formbuilders@5.28.0
  - @memberjunction/actions-bizapps-lms@5.28.0
  - @memberjunction/actions-bizapps-social@5.28.0
  - @memberjunction/actions-content-autotag@5.28.0
  - @memberjunction/communication-types@5.28.0
  - @memberjunction/entity-communications-base@5.28.0
  - @memberjunction/communication-ms-graph@5.28.0
  - @memberjunction/communication-sendgrid@5.28.0
  - @memberjunction/doc-utils@5.28.0
  - @memberjunction/encryption@5.28.0
  - @memberjunction/data-context-server@5.28.0
  - @memberjunction/queue@5.28.0
  - @memberjunction/storage@5.28.0
  - @memberjunction/messaging-adapters@5.28.0
  - @memberjunction/scheduling-actions@5.28.0
  - @memberjunction/scheduling-engine-base@5.28.0
  - @memberjunction/search-engine@5.28.0
  - @memberjunction/server-extensions-core@5.28.0
  - @memberjunction/templates@5.28.0
  - @memberjunction/ai-provider-bundle@5.28.0
  - @memberjunction/ai-anthropic@5.28.0
  - @memberjunction/ai-azure@5.28.0
  - @memberjunction/ai-bedrock@5.28.0
  - @memberjunction/ai-betty-bot@5.28.0
  - @memberjunction/ai-blackforestlabs@5.28.0
  - @memberjunction/ai-cerebras@5.28.0
  - @memberjunction/ai-cohere@5.28.0
  - @memberjunction/ai-elevenlabs@5.28.0
  - @memberjunction/ai-fireworks@5.28.0
  - @memberjunction/ai-gemini@5.28.0
  - @memberjunction/ai-groq@5.28.0
  - @memberjunction/ai-heygen@5.28.0
  - @memberjunction/ai-lmstudio@5.28.0
  - @memberjunction/ai-local-embeddings@5.28.0
  - @memberjunction/ai-minimax@5.28.0
  - @memberjunction/ai-mistral@5.28.0
  - @memberjunction/ai-ollama@5.28.0
  - @memberjunction/ai-openai@5.28.0
  - @memberjunction/ai-openrouter@5.28.0
  - @memberjunction/ai-vertex@5.28.0
  - @memberjunction/ai-zhipu@5.28.0
  - @memberjunction/ai-xai@5.28.0

## 5.27.1

### Patch Changes

- Updated dependencies [6c39ff0]
  - @memberjunction/server@5.27.1
  - @memberjunction/ai-agent-manager@5.27.1
  - @memberjunction/ai-agents@5.27.1
  - @memberjunction/ai-engine-base@5.27.1
  - @memberjunction/ai-core-plus@5.27.1
  - @memberjunction/tag-engine-base@5.27.1
  - @memberjunction/computer-use-engine@5.27.1
  - @memberjunction/ai-anthropic@5.27.1
  - @memberjunction/ai-azure@5.27.1
  - @memberjunction/ai-bedrock@5.27.1
  - @memberjunction/ai-betty-bot@5.27.1
  - @memberjunction/ai-blackforestlabs@5.27.1
  - @memberjunction/ai-cerebras@5.27.1
  - @memberjunction/ai-cohere@5.27.1
  - @memberjunction/ai-elevenlabs@5.27.1
  - @memberjunction/ai-fireworks@5.27.1
  - @memberjunction/ai-gemini@5.27.1
  - @memberjunction/ai-groq@5.27.1
  - @memberjunction/ai-heygen@5.27.1
  - @memberjunction/ai-lmstudio@5.27.1
  - @memberjunction/ai-local-embeddings@5.27.1
  - @memberjunction/ai-minimax@5.27.1
  - @memberjunction/ai-mistral@5.27.1
  - @memberjunction/ai-ollama@5.27.1
  - @memberjunction/ai-openai@5.27.1
  - @memberjunction/ai-openrouter@5.27.1
  - @memberjunction/ai-recommendations-rex@5.27.1
  - @memberjunction/ai-vertex@5.27.1
  - @memberjunction/ai-zhipu@5.27.1
  - @memberjunction/ai-xai@5.27.1
  - @memberjunction/ai-reranker@5.27.1
  - @memberjunction/ai-vectors-pinecone@5.27.1
  - @memberjunction/ai-vectors-qdrant@5.27.1
  - @memberjunction/ai-vectors-pgvector@5.27.1
  - @memberjunction/actions-apollo@5.27.1
  - @memberjunction/actions-base@5.27.1
  - @memberjunction/actions-bizapps-accounting@5.27.1
  - @memberjunction/actions-bizapps-crm@5.27.1
  - @memberjunction/actions-bizapps-formbuilders@5.27.1
  - @memberjunction/actions-bizapps-lms@5.27.1
  - @memberjunction/actions-bizapps-social@5.27.1
  - @memberjunction/actions-content-autotag@5.27.1
  - @memberjunction/core-actions@5.27.1
  - @memberjunction/actions@5.27.1
  - @memberjunction/codegen-lib@5.27.1
  - @memberjunction/communication-types@5.27.1
  - @memberjunction/entity-communications-base@5.27.1
  - @memberjunction/communication-ms-graph@5.27.1
  - @memberjunction/communication-sendgrid@5.27.1
  - @memberjunction/content-autotagging@5.27.1
  - @memberjunction/doc-utils@5.27.1
  - @memberjunction/encryption@5.27.1
  - @memberjunction/integration-actions@5.27.1
  - @memberjunction/integration-connectors@5.27.1
  - @memberjunction/integration-engine@5.27.1
  - @memberjunction/core@5.27.1
  - @memberjunction/core-entities@5.27.1
  - @memberjunction/core-entities-server@5.27.1
  - @memberjunction/data-context-server@5.27.1
  - @memberjunction/queue@5.27.1
  - @memberjunction/storage@5.27.1
  - @memberjunction/messaging-adapters@5.27.1
  - @memberjunction/scheduling-actions@5.27.1
  - @memberjunction/scheduling-engine-base@5.27.1
  - @memberjunction/scheduling-engine@5.27.1
  - @memberjunction/search-engine@5.27.1
  - @memberjunction/server-extensions-core@5.27.1
  - @memberjunction/templates@5.27.1
  - @memberjunction/testing-engine@5.27.1
  - @memberjunction/ai-provider-bundle@5.27.1

## 5.27.0

### Patch Changes

- Updated dependencies [4357090]
  - @memberjunction/content-autotagging@5.27.0
  - @memberjunction/core-entities-server@5.27.0
  - @memberjunction/actions-content-autotag@5.27.0
  - @memberjunction/core-actions@5.27.0
  - @memberjunction/server@5.27.0
  - @memberjunction/codegen-lib@5.27.0
  - @memberjunction/communication-ms-graph@5.27.0
  - @memberjunction/messaging-adapters@5.27.0
  - @memberjunction/scheduling-engine@5.27.0
  - @memberjunction/ai-agent-manager@5.27.0
  - @memberjunction/ai-agents@5.27.0
  - @memberjunction/ai-engine-base@5.27.0
  - @memberjunction/ai-core-plus@5.27.0
  - @memberjunction/tag-engine-base@5.27.0
  - @memberjunction/computer-use-engine@5.27.0
  - @memberjunction/ai-anthropic@5.27.0
  - @memberjunction/ai-azure@5.27.0
  - @memberjunction/ai-bedrock@5.27.0
  - @memberjunction/ai-betty-bot@5.27.0
  - @memberjunction/ai-blackforestlabs@5.27.0
  - @memberjunction/ai-provider-bundle@5.27.0
  - @memberjunction/ai-cerebras@5.27.0
  - @memberjunction/ai-cohere@5.27.0
  - @memberjunction/ai-elevenlabs@5.27.0
  - @memberjunction/ai-fireworks@5.27.0
  - @memberjunction/ai-gemini@5.27.0
  - @memberjunction/ai-groq@5.27.0
  - @memberjunction/ai-heygen@5.27.0
  - @memberjunction/ai-lmstudio@5.27.0
  - @memberjunction/ai-local-embeddings@5.27.0
  - @memberjunction/ai-minimax@5.27.0
  - @memberjunction/ai-mistral@5.27.0
  - @memberjunction/ai-ollama@5.27.0
  - @memberjunction/ai-openai@5.27.0
  - @memberjunction/ai-openrouter@5.27.0
  - @memberjunction/ai-recommendations-rex@5.27.0
  - @memberjunction/ai-vertex@5.27.0
  - @memberjunction/ai-zhipu@5.27.0
  - @memberjunction/ai-xai@5.27.0
  - @memberjunction/ai-reranker@5.27.0
  - @memberjunction/ai-vectors-pinecone@5.27.0
  - @memberjunction/ai-vectors-qdrant@5.27.0
  - @memberjunction/ai-vectors-pgvector@5.27.0
  - @memberjunction/actions-apollo@5.27.0
  - @memberjunction/actions-base@5.27.0
  - @memberjunction/actions-bizapps-accounting@5.27.0
  - @memberjunction/actions-bizapps-crm@5.27.0
  - @memberjunction/actions-bizapps-formbuilders@5.27.0
  - @memberjunction/actions-bizapps-lms@5.27.0
  - @memberjunction/actions-bizapps-social@5.27.0
  - @memberjunction/actions@5.27.0
  - @memberjunction/communication-types@5.27.0
  - @memberjunction/entity-communications-base@5.27.0
  - @memberjunction/communication-sendgrid@5.27.0
  - @memberjunction/doc-utils@5.27.0
  - @memberjunction/encryption@5.27.0
  - @memberjunction/integration-actions@5.27.0
  - @memberjunction/integration-connectors@5.27.0
  - @memberjunction/integration-engine@5.27.0
  - @memberjunction/core@5.27.0
  - @memberjunction/core-entities@5.27.0
  - @memberjunction/data-context-server@5.27.0
  - @memberjunction/queue@5.27.0
  - @memberjunction/storage@5.27.0
  - @memberjunction/scheduling-actions@5.27.0
  - @memberjunction/scheduling-engine-base@5.27.0
  - @memberjunction/search-engine@5.27.0
  - @memberjunction/server-extensions-core@5.27.0
  - @memberjunction/templates@5.27.0
  - @memberjunction/testing-engine@5.27.0

## 5.26.0

### Patch Changes

- 55de456: Fix missing dependencies across 17 packages that accumulated while knip dependency checking was silently broken. Repair knip infrastructure: disable crashing vitest plugin, harden CI workflow to fail-fast on tool crashes instead of silently passing, and fix hardcoded Angular version in auto-fix script.
- a1002f4: - Entities now expose AllowCaching as the runtime source of truth for
- Updated dependencies [55de456]
- Updated dependencies [a1002f4]
  - @memberjunction/ai-agents@5.26.0
  - @memberjunction/core-actions@5.26.0
  - @memberjunction/core-entities@5.26.0
  - @memberjunction/integration-actions@5.26.0
  - @memberjunction/server@5.26.0
  - @memberjunction/codegen-lib@5.26.0
  - @memberjunction/core@5.26.0
  - @memberjunction/ai-agent-manager@5.26.0
  - @memberjunction/messaging-adapters@5.26.0
  - @memberjunction/scheduling-engine@5.26.0
  - @memberjunction/testing-engine@5.26.0
  - @memberjunction/actions-content-autotag@5.26.0
  - @memberjunction/ai-engine-base@5.26.0
  - @memberjunction/ai-core-plus@5.26.0
  - @memberjunction/tag-engine-base@5.26.0
  - @memberjunction/computer-use-engine@5.26.0
  - @memberjunction/ai-recommendations-rex@5.26.0
  - @memberjunction/ai-reranker@5.26.0
  - @memberjunction/actions-apollo@5.26.0
  - @memberjunction/actions-base@5.26.0
  - @memberjunction/actions-bizapps-accounting@5.26.0
  - @memberjunction/actions-bizapps-crm@5.26.0
  - @memberjunction/actions-bizapps-formbuilders@5.26.0
  - @memberjunction/actions-bizapps-lms@5.26.0
  - @memberjunction/actions-bizapps-social@5.26.0
  - @memberjunction/actions@5.26.0
  - @memberjunction/communication-types@5.26.0
  - @memberjunction/entity-communications-base@5.26.0
  - @memberjunction/communication-ms-graph@5.26.0
  - @memberjunction/communication-sendgrid@5.26.0
  - @memberjunction/content-autotagging@5.26.0
  - @memberjunction/doc-utils@5.26.0
  - @memberjunction/encryption@5.26.0
  - @memberjunction/integration-connectors@5.26.0
  - @memberjunction/integration-engine@5.26.0
  - @memberjunction/core-entities-server@5.26.0
  - @memberjunction/queue@5.26.0
  - @memberjunction/storage@5.26.0
  - @memberjunction/scheduling-actions@5.26.0
  - @memberjunction/scheduling-engine-base@5.26.0
  - @memberjunction/search-engine@5.26.0
  - @memberjunction/templates@5.26.0
  - @memberjunction/ai-vectors-pinecone@5.26.0
  - @memberjunction/ai-vectors-qdrant@5.26.0
  - @memberjunction/ai-vectors-pgvector@5.26.0
  - @memberjunction/data-context-server@5.26.0
  - @memberjunction/server-extensions-core@5.26.0
  - @memberjunction/ai-provider-bundle@5.26.0
  - @memberjunction/ai-anthropic@5.26.0
  - @memberjunction/ai-azure@5.26.0
  - @memberjunction/ai-bedrock@5.26.0
  - @memberjunction/ai-betty-bot@5.26.0
  - @memberjunction/ai-blackforestlabs@5.26.0
  - @memberjunction/ai-cerebras@5.26.0
  - @memberjunction/ai-cohere@5.26.0
  - @memberjunction/ai-elevenlabs@5.26.0
  - @memberjunction/ai-fireworks@5.26.0
  - @memberjunction/ai-gemini@5.26.0
  - @memberjunction/ai-groq@5.26.0
  - @memberjunction/ai-heygen@5.26.0
  - @memberjunction/ai-lmstudio@5.26.0
  - @memberjunction/ai-local-embeddings@5.26.0
  - @memberjunction/ai-minimax@5.26.0
  - @memberjunction/ai-mistral@5.26.0
  - @memberjunction/ai-ollama@5.26.0
  - @memberjunction/ai-openai@5.26.0
  - @memberjunction/ai-openrouter@5.26.0
  - @memberjunction/ai-vertex@5.26.0
  - @memberjunction/ai-zhipu@5.26.0
  - @memberjunction/ai-xai@5.26.0

## 5.25.0

### Patch Changes

- fc8cd52: Autotagging pipeline with run tracking, retry, and tag merge/delete; taxonomy server-side SQL aggregates; vector sync credential engine integration; search resolver and organic key support; unit test fixes across geo-core, ai-vector-sync, MJServer, and UUID compliance.
- Updated dependencies [fc8cd52]
- Updated dependencies [4f8e980]
- Updated dependencies [d6370e8]
- Updated dependencies [008a62d]
- Updated dependencies [7ddf732]
- Updated dependencies [62af878]
- Updated dependencies [cbcf477]
- Updated dependencies [33802a7]
  - @memberjunction/core@5.25.0
  - @memberjunction/actions-content-autotag@5.25.0
  - @memberjunction/content-autotagging@5.25.0
  - @memberjunction/core-entities@5.25.0
  - @memberjunction/core-entities-server@5.25.0
  - @memberjunction/server@5.25.0
  - @memberjunction/codegen-lib@5.25.0
  - @memberjunction/actions@5.25.0
  - @memberjunction/ai-agents@5.25.0
  - @memberjunction/actions-bizapps-social@5.25.0
  - @memberjunction/ai-agent-manager@5.25.0
  - @memberjunction/ai-engine-base@5.25.0
  - @memberjunction/ai-core-plus@5.25.0
  - @memberjunction/tag-engine-base@5.25.0
  - @memberjunction/computer-use-engine@5.25.0
  - @memberjunction/ai-recommendations-rex@5.25.0
  - @memberjunction/ai-reranker@5.25.0
  - @memberjunction/ai-vectors-pinecone@5.25.0
  - @memberjunction/ai-vectors-qdrant@5.25.0
  - @memberjunction/ai-vectors-pgvector@5.25.0
  - @memberjunction/actions-apollo@5.25.0
  - @memberjunction/actions-base@5.25.0
  - @memberjunction/actions-bizapps-accounting@5.25.0
  - @memberjunction/actions-bizapps-crm@5.25.0
  - @memberjunction/actions-bizapps-formbuilders@5.25.0
  - @memberjunction/actions-bizapps-lms@5.25.0
  - @memberjunction/core-actions@5.25.0
  - @memberjunction/communication-types@5.25.0
  - @memberjunction/entity-communications-base@5.25.0
  - @memberjunction/communication-ms-graph@5.25.0
  - @memberjunction/communication-sendgrid@5.25.0
  - @memberjunction/doc-utils@5.25.0
  - @memberjunction/encryption@5.25.0
  - @memberjunction/integration-actions@5.25.0
  - @memberjunction/integration-connectors@5.25.0
  - @memberjunction/integration-engine@5.25.0
  - @memberjunction/data-context-server@5.25.0
  - @memberjunction/queue@5.25.0
  - @memberjunction/storage@5.25.0
  - @memberjunction/messaging-adapters@5.25.0
  - @memberjunction/scheduling-actions@5.25.0
  - @memberjunction/scheduling-engine-base@5.25.0
  - @memberjunction/scheduling-engine@5.25.0
  - @memberjunction/server-extensions-core@5.25.0
  - @memberjunction/templates@5.25.0
  - @memberjunction/testing-engine@5.25.0
  - @memberjunction/ai-provider-bundle@5.25.0
  - @memberjunction/ai-anthropic@5.25.0
  - @memberjunction/ai-azure@5.25.0
  - @memberjunction/ai-bedrock@5.25.0
  - @memberjunction/ai-betty-bot@5.25.0
  - @memberjunction/ai-blackforestlabs@5.25.0
  - @memberjunction/ai-cerebras@5.25.0
  - @memberjunction/ai-cohere@5.25.0
  - @memberjunction/ai-elevenlabs@5.25.0
  - @memberjunction/ai-fireworks@5.25.0
  - @memberjunction/ai-gemini@5.25.0
  - @memberjunction/ai-groq@5.25.0
  - @memberjunction/ai-heygen@5.25.0
  - @memberjunction/ai-lmstudio@5.25.0
  - @memberjunction/ai-local-embeddings@5.25.0
  - @memberjunction/ai-minimax@5.25.0
  - @memberjunction/ai-mistral@5.25.0
  - @memberjunction/ai-ollama@5.25.0
  - @memberjunction/ai-openai@5.25.0
  - @memberjunction/ai-openrouter@5.25.0
  - @memberjunction/ai-vertex@5.25.0
  - @memberjunction/ai-zhipu@5.25.0
  - @memberjunction/ai-xai@5.25.0

## 5.24.0

### Minor Changes

- c318a0c: metadata + migrations in this PR == minor

### Patch Changes

- Updated dependencies [c318a0c]
- Updated dependencies [c8caf2c]
- Updated dependencies [3a35955]
- Updated dependencies [1912726]
  - @memberjunction/ai-agents@5.24.0
  - @memberjunction/ai-core-plus@5.24.0
  - @memberjunction/tag-engine-base@5.24.0
  - @memberjunction/ai-vectors-pinecone@5.24.0
  - @memberjunction/ai-vectors-qdrant@5.24.0
  - @memberjunction/ai-vectors-pgvector@5.24.0
  - @memberjunction/actions-content-autotag@5.24.0
  - @memberjunction/codegen-lib@5.24.0
  - @memberjunction/content-autotagging@5.24.0
  - @memberjunction/core@5.24.0
  - @memberjunction/core-entities@5.24.0
  - @memberjunction/core-entities-server@5.24.0
  - @memberjunction/server@5.24.0
  - @memberjunction/actions-bizapps-lms@5.24.0
  - @memberjunction/ai-agent-manager@5.24.0
  - @memberjunction/core-actions@5.24.0
  - @memberjunction/messaging-adapters@5.24.0
  - @memberjunction/scheduling-engine@5.24.0
  - @memberjunction/testing-engine@5.24.0
  - @memberjunction/ai-engine-base@5.24.0
  - @memberjunction/computer-use-engine@5.24.0
  - @memberjunction/ai-reranker@5.24.0
  - @memberjunction/actions@5.24.0
  - @memberjunction/templates@5.24.0
  - @memberjunction/ai-provider-bundle@5.24.0
  - @memberjunction/ai-recommendations-rex@5.24.0
  - @memberjunction/actions-apollo@5.24.0
  - @memberjunction/actions-base@5.24.0
  - @memberjunction/actions-bizapps-accounting@5.24.0
  - @memberjunction/actions-bizapps-crm@5.24.0
  - @memberjunction/actions-bizapps-formbuilders@5.24.0
  - @memberjunction/actions-bizapps-social@5.24.0
  - @memberjunction/communication-types@5.24.0
  - @memberjunction/entity-communications-base@5.24.0
  - @memberjunction/communication-ms-graph@5.24.0
  - @memberjunction/communication-sendgrid@5.24.0
  - @memberjunction/doc-utils@5.24.0
  - @memberjunction/encryption@5.24.0
  - @memberjunction/integration-actions@5.24.0
  - @memberjunction/integration-connectors@5.24.0
  - @memberjunction/integration-engine@5.24.0
  - @memberjunction/data-context-server@5.24.0
  - @memberjunction/queue@5.24.0
  - @memberjunction/storage@5.24.0
  - @memberjunction/scheduling-actions@5.24.0
  - @memberjunction/scheduling-engine-base@5.24.0
  - @memberjunction/server-extensions-core@5.24.0
  - @memberjunction/ai-anthropic@5.24.0
  - @memberjunction/ai-azure@5.24.0
  - @memberjunction/ai-bedrock@5.24.0
  - @memberjunction/ai-betty-bot@5.24.0
  - @memberjunction/ai-blackforestlabs@5.24.0
  - @memberjunction/ai-cerebras@5.24.0
  - @memberjunction/ai-cohere@5.24.0
  - @memberjunction/ai-elevenlabs@5.24.0
  - @memberjunction/ai-fireworks@5.24.0
  - @memberjunction/ai-gemini@5.24.0
  - @memberjunction/ai-groq@5.24.0
  - @memberjunction/ai-heygen@5.24.0
  - @memberjunction/ai-lmstudio@5.24.0
  - @memberjunction/ai-local-embeddings@5.24.0
  - @memberjunction/ai-minimax@5.24.0
  - @memberjunction/ai-mistral@5.24.0
  - @memberjunction/ai-ollama@5.24.0
  - @memberjunction/ai-openai@5.24.0
  - @memberjunction/ai-openrouter@5.24.0
  - @memberjunction/ai-vertex@5.24.0
  - @memberjunction/ai-zhipu@5.24.0
  - @memberjunction/ai-xai@5.24.0

## 5.23.0

### Patch Changes

- 1d1e02e: Knowledge Hub Phase 2: autotagging pipeline, duplicate detection dashboards, and client tool invocation system.

  Autotagging: Run Pipeline button with real-time progress, direct vectorization of content items (bypasses entity documents), pipeline stage visualization, Gemini 3 Flash tagging.

  Duplicate Detection: Run Detection button with entity document picker, progress via PubSub, Kanban approve/reject with persistence.

  Client Tools: New 'ClientTools' step type in BaseAgent enabling browser-side tool invocation (navigation, UI display, tab switching) during agent execution. Includes ClientToolRequestManager server singleton, GraphQL subscription transport, runtime tool decoration, three-level timeout, loop agent integration, and 646-line documentation guide.

- Updated dependencies [247df16]
- Updated dependencies [37dc301]
- Updated dependencies [9250070]
- Updated dependencies [513b20c]
- Updated dependencies [44bc22b]
- Updated dependencies [1d1e02e]
- Updated dependencies [c17be20]
  - @memberjunction/core@5.23.0
  - @memberjunction/core-entities-server@5.23.0
  - @memberjunction/ai-agents@5.23.0
  - @memberjunction/codegen-lib@5.23.0
  - @memberjunction/ai-vectors-pinecone@5.23.0
  - @memberjunction/core-entities@5.23.0
  - @memberjunction/server@5.23.0
  - @memberjunction/ai-core-plus@5.23.0
  - @memberjunction/content-autotagging@5.23.0
  - @memberjunction/actions-content-autotag@5.23.0
  - @memberjunction/computer-use-engine@5.23.0
  - @memberjunction/ai-agent-manager@5.23.0
  - @memberjunction/ai-engine-base@5.23.0
  - @memberjunction/ai-recommendations-rex@5.23.0
  - @memberjunction/ai-reranker@5.23.0
  - @memberjunction/actions-apollo@5.23.0
  - @memberjunction/actions-base@5.23.0
  - @memberjunction/actions-bizapps-accounting@5.23.0
  - @memberjunction/actions-bizapps-crm@5.23.0
  - @memberjunction/actions-bizapps-formbuilders@5.23.0
  - @memberjunction/actions-bizapps-lms@5.23.0
  - @memberjunction/actions-bizapps-social@5.23.0
  - @memberjunction/core-actions@5.23.0
  - @memberjunction/actions@5.23.0
  - @memberjunction/communication-types@5.23.0
  - @memberjunction/entity-communications-base@5.23.0
  - @memberjunction/communication-ms-graph@5.23.0
  - @memberjunction/communication-sendgrid@5.23.0
  - @memberjunction/doc-utils@5.23.0
  - @memberjunction/encryption@5.23.0
  - @memberjunction/integration-actions@5.23.0
  - @memberjunction/integration-connectors@5.23.0
  - @memberjunction/integration-engine@5.23.0
  - @memberjunction/data-context-server@5.23.0
  - @memberjunction/queue@5.23.0
  - @memberjunction/storage@5.23.0
  - @memberjunction/messaging-adapters@5.23.0
  - @memberjunction/scheduling-actions@5.23.0
  - @memberjunction/scheduling-engine-base@5.23.0
  - @memberjunction/scheduling-engine@5.23.0
  - @memberjunction/server-extensions-core@5.23.0
  - @memberjunction/templates@5.23.0
  - @memberjunction/testing-engine@5.23.0
  - @memberjunction/ai-anthropic@5.23.0
  - @memberjunction/ai-azure@5.23.0
  - @memberjunction/ai-bedrock@5.23.0
  - @memberjunction/ai-betty-bot@5.23.0
  - @memberjunction/ai-blackforestlabs@5.23.0
  - @memberjunction/ai-cerebras@5.23.0
  - @memberjunction/ai-cohere@5.23.0
  - @memberjunction/ai-elevenlabs@5.23.0
  - @memberjunction/ai-fireworks@5.23.0
  - @memberjunction/ai-gemini@5.23.0
  - @memberjunction/ai-groq@5.23.0
  - @memberjunction/ai-heygen@5.23.0
  - @memberjunction/ai-lmstudio@5.23.0
  - @memberjunction/ai-local-embeddings@5.23.0
  - @memberjunction/ai-minimax@5.23.0
  - @memberjunction/ai-mistral@5.23.0
  - @memberjunction/ai-ollama@5.23.0
  - @memberjunction/ai-openai@5.23.0
  - @memberjunction/ai-openrouter@5.23.0
  - @memberjunction/ai-vertex@5.23.0
  - @memberjunction/ai-zhipu@5.23.0
  - @memberjunction/ai-xai@5.23.0
  - @memberjunction/ai-provider-bundle@5.23.0

## 5.22.0

### Minor Changes

- a42aba6: metadata

### Patch Changes

- Updated dependencies [0b23772]
- Updated dependencies [cf91278]
- Updated dependencies [6a5093b]
- Updated dependencies [e123e4b]
- Updated dependencies [21e0b69]
- Updated dependencies [a42aba6]
- Updated dependencies [f2a6bec]
  - @memberjunction/ai-core-plus@5.22.0
  - @memberjunction/ai-agents@5.22.0
  - @memberjunction/server@5.22.0
  - @memberjunction/core@5.22.0
  - @memberjunction/ai-vectors-pinecone@5.22.0
  - @memberjunction/content-autotagging@5.22.0
  - @memberjunction/codegen-lib@5.22.0
  - @memberjunction/ai-agent-manager@5.22.0
  - @memberjunction/ai-engine-base@5.22.0
  - @memberjunction/computer-use-engine@5.22.0
  - @memberjunction/ai-reranker@5.22.0
  - @memberjunction/core-actions@5.22.0
  - @memberjunction/actions@5.22.0
  - @memberjunction/core-entities-server@5.22.0
  - @memberjunction/messaging-adapters@5.22.0
  - @memberjunction/scheduling-engine@5.22.0
  - @memberjunction/templates@5.22.0
  - @memberjunction/testing-engine@5.22.0
  - @memberjunction/ai-recommendations-rex@5.22.0
  - @memberjunction/actions-apollo@5.22.0
  - @memberjunction/actions-base@5.22.0
  - @memberjunction/actions-bizapps-accounting@5.22.0
  - @memberjunction/actions-bizapps-crm@5.22.0
  - @memberjunction/actions-bizapps-formbuilders@5.22.0
  - @memberjunction/actions-bizapps-lms@5.22.0
  - @memberjunction/actions-bizapps-social@5.22.0
  - @memberjunction/communication-types@5.22.0
  - @memberjunction/entity-communications-base@5.22.0
  - @memberjunction/communication-ms-graph@5.22.0
  - @memberjunction/communication-sendgrid@5.22.0
  - @memberjunction/doc-utils@5.22.0
  - @memberjunction/encryption@5.22.0
  - @memberjunction/integration-actions@5.22.0
  - @memberjunction/integration-connectors@5.22.0
  - @memberjunction/integration-engine@5.22.0
  - @memberjunction/core-entities@5.22.0
  - @memberjunction/data-context-server@5.22.0
  - @memberjunction/queue@5.22.0
  - @memberjunction/storage@5.22.0
  - @memberjunction/scheduling-actions@5.22.0
  - @memberjunction/scheduling-engine-base@5.22.0
  - @memberjunction/server-extensions-core@5.22.0
  - @memberjunction/ai-provider-bundle@5.22.0
  - @memberjunction/ai-anthropic@5.22.0
  - @memberjunction/ai-azure@5.22.0
  - @memberjunction/ai-bedrock@5.22.0
  - @memberjunction/ai-betty-bot@5.22.0
  - @memberjunction/ai-blackforestlabs@5.22.0
  - @memberjunction/ai-cerebras@5.22.0
  - @memberjunction/ai-cohere@5.22.0
  - @memberjunction/ai-elevenlabs@5.22.0
  - @memberjunction/ai-fireworks@5.22.0
  - @memberjunction/ai-gemini@5.22.0
  - @memberjunction/ai-groq@5.22.0
  - @memberjunction/ai-heygen@5.22.0
  - @memberjunction/ai-lmstudio@5.22.0
  - @memberjunction/ai-local-embeddings@5.22.0
  - @memberjunction/ai-minimax@5.22.0
  - @memberjunction/ai-mistral@5.22.0
  - @memberjunction/ai-ollama@5.22.0
  - @memberjunction/ai-openai@5.22.0
  - @memberjunction/ai-openrouter@5.22.0
  - @memberjunction/ai-vertex@5.22.0
  - @memberjunction/ai-zhipu@5.22.0
  - @memberjunction/ai-xai@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [c7dfb20]
- Updated dependencies [1bf67de]
- Updated dependencies [b29716c]
- Updated dependencies [76cd2bc]
  - @memberjunction/ai-vectors-pinecone@5.21.0
  - @memberjunction/core@5.21.0
  - @memberjunction/core-entities-server@5.21.0
  - @memberjunction/messaging-adapters@5.21.0
  - @memberjunction/ai-agents@5.21.0
  - @memberjunction/ai-core-plus@5.21.0
  - @memberjunction/ai-provider-bundle@5.21.0
  - @memberjunction/server@5.21.0
  - @memberjunction/core-actions@5.21.0
  - @memberjunction/ai-agent-manager@5.21.0
  - @memberjunction/ai-engine-base@5.21.0
  - @memberjunction/computer-use-engine@5.21.0
  - @memberjunction/ai-recommendations-rex@5.21.0
  - @memberjunction/ai-reranker@5.21.0
  - @memberjunction/actions-apollo@5.21.0
  - @memberjunction/actions-base@5.21.0
  - @memberjunction/actions-bizapps-accounting@5.21.0
  - @memberjunction/actions-bizapps-crm@5.21.0
  - @memberjunction/actions-bizapps-formbuilders@5.21.0
  - @memberjunction/actions-bizapps-lms@5.21.0
  - @memberjunction/actions-bizapps-social@5.21.0
  - @memberjunction/actions@5.21.0
  - @memberjunction/codegen-lib@5.21.0
  - @memberjunction/communication-types@5.21.0
  - @memberjunction/entity-communications-base@5.21.0
  - @memberjunction/communication-ms-graph@5.21.0
  - @memberjunction/communication-sendgrid@5.21.0
  - @memberjunction/content-autotagging@5.21.0
  - @memberjunction/doc-utils@5.21.0
  - @memberjunction/encryption@5.21.0
  - @memberjunction/integration-actions@5.21.0
  - @memberjunction/integration-connectors@5.21.0
  - @memberjunction/integration-engine@5.21.0
  - @memberjunction/core-entities@5.21.0
  - @memberjunction/data-context-server@5.21.0
  - @memberjunction/queue@5.21.0
  - @memberjunction/storage@5.21.0
  - @memberjunction/scheduling-actions@5.21.0
  - @memberjunction/scheduling-engine-base@5.21.0
  - @memberjunction/scheduling-engine@5.21.0
  - @memberjunction/server-extensions-core@5.21.0
  - @memberjunction/templates@5.21.0
  - @memberjunction/testing-engine@5.21.0
  - @memberjunction/ai-anthropic@5.21.0
  - @memberjunction/ai-azure@5.21.0
  - @memberjunction/ai-bedrock@5.21.0
  - @memberjunction/ai-betty-bot@5.21.0
  - @memberjunction/ai-blackforestlabs@5.21.0
  - @memberjunction/ai-cerebras@5.21.0
  - @memberjunction/ai-cohere@5.21.0
  - @memberjunction/ai-elevenlabs@5.21.0
  - @memberjunction/ai-fireworks@5.21.0
  - @memberjunction/ai-gemini@5.21.0
  - @memberjunction/ai-groq@5.21.0
  - @memberjunction/ai-heygen@5.21.0
  - @memberjunction/ai-lmstudio@5.21.0
  - @memberjunction/ai-local-embeddings@5.21.0
  - @memberjunction/ai-minimax@5.21.0
  - @memberjunction/ai-mistral@5.21.0
  - @memberjunction/ai-ollama@5.21.0
  - @memberjunction/ai-openai@5.21.0
  - @memberjunction/ai-openrouter@5.21.0
  - @memberjunction/ai-vertex@5.21.0
  - @memberjunction/ai-zhipu@5.21.0
  - @memberjunction/ai-xai@5.21.0

## 5.20.0

### Patch Changes

- Updated dependencies [7ab01a8]
- Updated dependencies [2298f8a]
  - @memberjunction/ai-agents@5.20.0
  - @memberjunction/core@5.20.0
  - @memberjunction/core-actions@5.20.0
  - @memberjunction/core-entities-server@5.20.0
  - @memberjunction/server@5.20.0
  - @memberjunction/ai-agent-manager@5.20.0
  - @memberjunction/messaging-adapters@5.20.0
  - @memberjunction/scheduling-engine@5.20.0
  - @memberjunction/testing-engine@5.20.0
  - @memberjunction/ai-engine-base@5.20.0
  - @memberjunction/ai-core-plus@5.20.0
  - @memberjunction/computer-use-engine@5.20.0
  - @memberjunction/ai-recommendations-rex@5.20.0
  - @memberjunction/ai-vectors-pinecone@5.20.0
  - @memberjunction/ai-reranker@5.20.0
  - @memberjunction/actions-apollo@5.20.0
  - @memberjunction/actions-base@5.20.0
  - @memberjunction/actions-bizapps-accounting@5.20.0
  - @memberjunction/actions-bizapps-crm@5.20.0
  - @memberjunction/actions-bizapps-formbuilders@5.20.0
  - @memberjunction/actions-bizapps-lms@5.20.0
  - @memberjunction/actions-bizapps-social@5.20.0
  - @memberjunction/actions@5.20.0
  - @memberjunction/codegen-lib@5.20.0
  - @memberjunction/communication-types@5.20.0
  - @memberjunction/entity-communications-base@5.20.0
  - @memberjunction/communication-ms-graph@5.20.0
  - @memberjunction/communication-sendgrid@5.20.0
  - @memberjunction/content-autotagging@5.20.0
  - @memberjunction/doc-utils@5.20.0
  - @memberjunction/encryption@5.20.0
  - @memberjunction/integration-actions@5.20.0
  - @memberjunction/integration-connectors@5.20.0
  - @memberjunction/integration-engine@5.20.0
  - @memberjunction/core-entities@5.20.0
  - @memberjunction/data-context-server@5.20.0
  - @memberjunction/queue@5.20.0
  - @memberjunction/storage@5.20.0
  - @memberjunction/scheduling-actions@5.20.0
  - @memberjunction/scheduling-engine-base@5.20.0
  - @memberjunction/server-extensions-core@5.20.0
  - @memberjunction/templates@5.20.0
  - @memberjunction/ai-provider-bundle@5.20.0
  - @memberjunction/ai-anthropic@5.20.0
  - @memberjunction/ai-azure@5.20.0
  - @memberjunction/ai-bedrock@5.20.0
  - @memberjunction/ai-betty-bot@5.20.0
  - @memberjunction/ai-blackforestlabs@5.20.0
  - @memberjunction/ai-cerebras@5.20.0
  - @memberjunction/ai-cohere@5.20.0
  - @memberjunction/ai-elevenlabs@5.20.0
  - @memberjunction/ai-fireworks@5.20.0
  - @memberjunction/ai-gemini@5.20.0
  - @memberjunction/ai-groq@5.20.0
  - @memberjunction/ai-heygen@5.20.0
  - @memberjunction/ai-lmstudio@5.20.0
  - @memberjunction/ai-local-embeddings@5.20.0
  - @memberjunction/ai-minimax@5.20.0
  - @memberjunction/ai-mistral@5.20.0
  - @memberjunction/ai-ollama@5.20.0
  - @memberjunction/ai-openai@5.20.0
  - @memberjunction/ai-openrouter@5.20.0
  - @memberjunction/ai-vertex@5.20.0
  - @memberjunction/ai-zhipu@5.20.0
  - @memberjunction/ai-xai@5.20.0

## 5.19.0

### Patch Changes

- Updated dependencies [f9001de]
  - @memberjunction/ai-agents@5.19.0
  - @memberjunction/ai-agent-manager@5.19.0
  - @memberjunction/core-actions@5.19.0
  - @memberjunction/server@5.19.0
  - @memberjunction/messaging-adapters@5.19.0
  - @memberjunction/scheduling-engine@5.19.0
  - @memberjunction/testing-engine@5.19.0
  - @memberjunction/codegen-lib@5.19.0
  - @memberjunction/computer-use-engine@5.19.0
  - @memberjunction/ai-engine-base@5.19.0
  - @memberjunction/ai-core-plus@5.19.0
  - @memberjunction/ai-anthropic@5.19.0
  - @memberjunction/ai-azure@5.19.0
  - @memberjunction/ai-bedrock@5.19.0
  - @memberjunction/ai-betty-bot@5.19.0
  - @memberjunction/ai-blackforestlabs@5.19.0
  - @memberjunction/ai-provider-bundle@5.19.0
  - @memberjunction/ai-cerebras@5.19.0
  - @memberjunction/ai-cohere@5.19.0
  - @memberjunction/ai-elevenlabs@5.19.0
  - @memberjunction/ai-fireworks@5.19.0
  - @memberjunction/ai-gemini@5.19.0
  - @memberjunction/ai-groq@5.19.0
  - @memberjunction/ai-heygen@5.19.0
  - @memberjunction/ai-lmstudio@5.19.0
  - @memberjunction/ai-local-embeddings@5.19.0
  - @memberjunction/ai-minimax@5.19.0
  - @memberjunction/ai-mistral@5.19.0
  - @memberjunction/ai-ollama@5.19.0
  - @memberjunction/ai-openai@5.19.0
  - @memberjunction/ai-openrouter@5.19.0
  - @memberjunction/ai-recommendations-rex@5.19.0
  - @memberjunction/ai-vectors-pinecone@5.19.0
  - @memberjunction/ai-vertex@5.19.0
  - @memberjunction/ai-zhipu@5.19.0
  - @memberjunction/ai-xai@5.19.0
  - @memberjunction/ai-reranker@5.19.0
  - @memberjunction/actions-apollo@5.19.0
  - @memberjunction/actions-base@5.19.0
  - @memberjunction/actions-bizapps-accounting@5.19.0
  - @memberjunction/actions-bizapps-crm@5.19.0
  - @memberjunction/actions-bizapps-formbuilders@5.19.0
  - @memberjunction/actions-bizapps-lms@5.19.0
  - @memberjunction/actions-bizapps-social@5.19.0
  - @memberjunction/actions@5.19.0
  - @memberjunction/communication-types@5.19.0
  - @memberjunction/entity-communications-base@5.19.0
  - @memberjunction/communication-ms-graph@5.19.0
  - @memberjunction/communication-sendgrid@5.19.0
  - @memberjunction/content-autotagging@5.19.0
  - @memberjunction/doc-utils@5.19.0
  - @memberjunction/encryption@5.19.0
  - @memberjunction/integration-actions@5.19.0
  - @memberjunction/integration-connectors@5.19.0
  - @memberjunction/integration-engine@5.19.0
  - @memberjunction/core@5.19.0
  - @memberjunction/core-entities@5.19.0
  - @memberjunction/core-entities-server@5.19.0
  - @memberjunction/data-context-server@5.19.0
  - @memberjunction/queue@5.19.0
  - @memberjunction/storage@5.19.0
  - @memberjunction/scheduling-actions@5.19.0
  - @memberjunction/scheduling-engine-base@5.19.0
  - @memberjunction/server-extensions-core@5.19.0
  - @memberjunction/templates@5.19.0

## 5.18.0

### Patch Changes

- Updated dependencies [322dac6]
- Updated dependencies [931740a]
- Updated dependencies [5f91957]
- Updated dependencies [ee4bf94]
  - @memberjunction/ai-agents@5.18.0
  - @memberjunction/ai-core-plus@5.18.0
  - @memberjunction/core-entities-server@5.18.0
  - @memberjunction/ai-agent-manager@5.18.0
  - @memberjunction/core-actions@5.18.0
  - @memberjunction/server@5.18.0
  - @memberjunction/messaging-adapters@5.18.0
  - @memberjunction/scheduling-engine@5.18.0
  - @memberjunction/testing-engine@5.18.0
  - @memberjunction/ai-engine-base@5.18.0
  - @memberjunction/computer-use-engine@5.18.0
  - @memberjunction/ai-reranker@5.18.0
  - @memberjunction/actions@5.18.0
  - @memberjunction/codegen-lib@5.18.0
  - @memberjunction/templates@5.18.0
  - @memberjunction/integration-engine@5.18.0
  - @memberjunction/ai-vectors-pinecone@5.18.0
  - @memberjunction/communication-ms-graph@5.18.0
  - @memberjunction/content-autotagging@5.18.0
  - @memberjunction/queue@5.18.0
  - @memberjunction/actions-apollo@5.18.0
  - @memberjunction/actions-bizapps-accounting@5.18.0
  - @memberjunction/actions-bizapps-crm@5.18.0
  - @memberjunction/actions-bizapps-formbuilders@5.18.0
  - @memberjunction/actions-bizapps-lms@5.18.0
  - @memberjunction/actions-bizapps-social@5.18.0
  - @memberjunction/integration-actions@5.18.0
  - @memberjunction/scheduling-actions@5.18.0
  - @memberjunction/integration-connectors@5.18.0
  - @memberjunction/ai-provider-bundle@5.18.0
  - @memberjunction/ai-anthropic@5.18.0
  - @memberjunction/ai-azure@5.18.0
  - @memberjunction/ai-bedrock@5.18.0
  - @memberjunction/ai-betty-bot@5.18.0
  - @memberjunction/ai-blackforestlabs@5.18.0
  - @memberjunction/ai-cerebras@5.18.0
  - @memberjunction/ai-cohere@5.18.0
  - @memberjunction/ai-elevenlabs@5.18.0
  - @memberjunction/ai-fireworks@5.18.0
  - @memberjunction/ai-gemini@5.18.0
  - @memberjunction/ai-groq@5.18.0
  - @memberjunction/ai-heygen@5.18.0
  - @memberjunction/ai-lmstudio@5.18.0
  - @memberjunction/ai-local-embeddings@5.18.0
  - @memberjunction/ai-minimax@5.18.0
  - @memberjunction/ai-mistral@5.18.0
  - @memberjunction/ai-ollama@5.18.0
  - @memberjunction/ai-openai@5.18.0
  - @memberjunction/ai-openrouter@5.18.0
  - @memberjunction/ai-recommendations-rex@5.18.0
  - @memberjunction/ai-vertex@5.18.0
  - @memberjunction/ai-zhipu@5.18.0
  - @memberjunction/ai-xai@5.18.0
  - @memberjunction/actions-base@5.18.0
  - @memberjunction/communication-types@5.18.0
  - @memberjunction/entity-communications-base@5.18.0
  - @memberjunction/communication-sendgrid@5.18.0
  - @memberjunction/doc-utils@5.18.0
  - @memberjunction/encryption@5.18.0
  - @memberjunction/core@5.18.0
  - @memberjunction/core-entities@5.18.0
  - @memberjunction/data-context-server@5.18.0
  - @memberjunction/storage@5.18.0
  - @memberjunction/scheduling-engine-base@5.18.0
  - @memberjunction/server-extensions-core@5.18.0

## 5.17.0

### Patch Changes

- bbfbf5e: Runtime Schema Update (RSU) system with 32 integration lifecycle API endpoints, schema evolution, sync cancellation, watermark filtering, progress polling, and cascade delete fixes.
- ecf8b77: Add Slack and Teams messaging adapters for MJ AI agents with server extension framework
- Updated dependencies [4b6fd2a]
- Updated dependencies [bbfbf5e]
- Updated dependencies [001fd3e]
- Updated dependencies [ecf8b77]
- Updated dependencies [9881045]
  - @memberjunction/core-entities-server@5.17.0
  - @memberjunction/server@5.17.0
  - @memberjunction/integration-engine@5.17.0
  - @memberjunction/codegen-lib@5.17.0
  - @memberjunction/messaging-adapters@5.17.0
  - @memberjunction/server-extensions-core@5.17.0
  - @memberjunction/core@5.17.0
  - @memberjunction/core-actions@5.17.0
  - @memberjunction/integration-actions@5.17.0
  - @memberjunction/integration-connectors@5.17.0
  - @memberjunction/scheduling-engine@5.17.0
  - @memberjunction/ai-agent-manager@5.17.0
  - @memberjunction/ai-agents@5.17.0
  - @memberjunction/ai-engine-base@5.17.0
  - @memberjunction/ai-core-plus@5.17.0
  - @memberjunction/computer-use-engine@5.17.0
  - @memberjunction/ai-recommendations-rex@5.17.0
  - @memberjunction/ai-vectors-pinecone@5.17.0
  - @memberjunction/ai-reranker@5.17.0
  - @memberjunction/actions-apollo@5.17.0
  - @memberjunction/actions-base@5.17.0
  - @memberjunction/actions-bizapps-accounting@5.17.0
  - @memberjunction/actions-bizapps-crm@5.17.0
  - @memberjunction/actions-bizapps-formbuilders@5.17.0
  - @memberjunction/actions-bizapps-lms@5.17.0
  - @memberjunction/actions-bizapps-social@5.17.0
  - @memberjunction/actions@5.17.0
  - @memberjunction/communication-types@5.17.0
  - @memberjunction/entity-communications-base@5.17.0
  - @memberjunction/communication-ms-graph@5.17.0
  - @memberjunction/communication-sendgrid@5.17.0
  - @memberjunction/content-autotagging@5.17.0
  - @memberjunction/doc-utils@5.17.0
  - @memberjunction/encryption@5.17.0
  - @memberjunction/core-entities@5.17.0
  - @memberjunction/data-context-server@5.17.0
  - @memberjunction/queue@5.17.0
  - @memberjunction/storage@5.17.0
  - @memberjunction/scheduling-actions@5.17.0
  - @memberjunction/scheduling-engine-base@5.17.0
  - @memberjunction/templates@5.17.0
  - @memberjunction/testing-engine@5.17.0
  - @memberjunction/ai-provider-bundle@5.17.0
  - @memberjunction/ai-anthropic@5.17.0
  - @memberjunction/ai-azure@5.17.0
  - @memberjunction/ai-bedrock@5.17.0
  - @memberjunction/ai-betty-bot@5.17.0
  - @memberjunction/ai-blackforestlabs@5.17.0
  - @memberjunction/ai-cerebras@5.17.0
  - @memberjunction/ai-cohere@5.17.0
  - @memberjunction/ai-elevenlabs@5.17.0
  - @memberjunction/ai-fireworks@5.17.0
  - @memberjunction/ai-gemini@5.17.0
  - @memberjunction/ai-groq@5.17.0
  - @memberjunction/ai-heygen@5.17.0
  - @memberjunction/ai-lmstudio@5.17.0
  - @memberjunction/ai-local-embeddings@5.17.0
  - @memberjunction/ai-minimax@5.17.0
  - @memberjunction/ai-mistral@5.17.0
  - @memberjunction/ai-ollama@5.17.0
  - @memberjunction/ai-openai@5.17.0
  - @memberjunction/ai-openrouter@5.17.0
  - @memberjunction/ai-vertex@5.17.0
  - @memberjunction/ai-zhipu@5.17.0
  - @memberjunction/ai-xai@5.17.0

## 5.16.0

### Patch Changes

- Updated dependencies [2387400]
- Updated dependencies [526cfb8]
- Updated dependencies [11dba07]
  - @memberjunction/core@5.16.0
  - @memberjunction/server@5.16.0
  - @memberjunction/ai-agent-manager@5.16.0
  - @memberjunction/ai-agents@5.16.0
  - @memberjunction/ai-engine-base@5.16.0
  - @memberjunction/ai-core-plus@5.16.0
  - @memberjunction/computer-use-engine@5.16.0
  - @memberjunction/ai-recommendations-rex@5.16.0
  - @memberjunction/ai-vectors-pinecone@5.16.0
  - @memberjunction/ai-reranker@5.16.0
  - @memberjunction/actions-apollo@5.16.0
  - @memberjunction/actions-base@5.16.0
  - @memberjunction/actions-bizapps-accounting@5.16.0
  - @memberjunction/actions-bizapps-crm@5.16.0
  - @memberjunction/actions-bizapps-formbuilders@5.16.0
  - @memberjunction/actions-bizapps-lms@5.16.0
  - @memberjunction/actions-bizapps-social@5.16.0
  - @memberjunction/core-actions@5.16.0
  - @memberjunction/actions@5.16.0
  - @memberjunction/communication-types@5.16.0
  - @memberjunction/entity-communications-base@5.16.0
  - @memberjunction/communication-ms-graph@5.16.0
  - @memberjunction/communication-sendgrid@5.16.0
  - @memberjunction/content-autotagging@5.16.0
  - @memberjunction/doc-utils@5.16.0
  - @memberjunction/encryption@5.16.0
  - @memberjunction/integration-actions@5.16.0
  - @memberjunction/integration-connectors@5.16.0
  - @memberjunction/integration-engine@5.16.0
  - @memberjunction/core-entities@5.16.0
  - @memberjunction/core-entities-server@5.16.0
  - @memberjunction/data-context-server@5.16.0
  - @memberjunction/queue@5.16.0
  - @memberjunction/storage@5.16.0
  - @memberjunction/scheduling-actions@5.16.0
  - @memberjunction/scheduling-engine-base@5.16.0
  - @memberjunction/scheduling-engine@5.16.0
  - @memberjunction/templates@5.16.0
  - @memberjunction/testing-engine@5.16.0
  - @memberjunction/ai-provider-bundle@5.16.0
  - @memberjunction/ai-anthropic@5.16.0
  - @memberjunction/ai-azure@5.16.0
  - @memberjunction/ai-bedrock@5.16.0
  - @memberjunction/ai-betty-bot@5.16.0
  - @memberjunction/ai-blackforestlabs@5.16.0
  - @memberjunction/ai-cerebras@5.16.0
  - @memberjunction/ai-cohere@5.16.0
  - @memberjunction/ai-elevenlabs@5.16.0
  - @memberjunction/ai-fireworks@5.16.0
  - @memberjunction/ai-gemini@5.16.0
  - @memberjunction/ai-groq@5.16.0
  - @memberjunction/ai-heygen@5.16.0
  - @memberjunction/ai-lmstudio@5.16.0
  - @memberjunction/ai-local-embeddings@5.16.0
  - @memberjunction/ai-minimax@5.16.0
  - @memberjunction/ai-mistral@5.16.0
  - @memberjunction/ai-ollama@5.16.0
  - @memberjunction/ai-openai@5.16.0
  - @memberjunction/ai-openrouter@5.16.0
  - @memberjunction/ai-vertex@5.16.0
  - @memberjunction/ai-zhipu@5.16.0
  - @memberjunction/ai-xai@5.16.0

## 5.15.0

### Patch Changes

- Updated dependencies [662d56b]
- Updated dependencies [d01f697]
- Updated dependencies [95a7b8e]
- Updated dependencies [2488c5c]
- Updated dependencies [c3e8b94]
- Updated dependencies [ee64a9a]
  - @memberjunction/core@5.15.0
  - @memberjunction/core-entities-server@5.15.0
  - @memberjunction/core-actions@5.15.0
  - @memberjunction/actions-bizapps-crm@5.15.0
  - @memberjunction/integration-actions@5.15.0
  - @memberjunction/integration-connectors@5.15.0
  - @memberjunction/ai-core-plus@5.15.0
  - @memberjunction/ai-anthropic@5.15.0
  - @memberjunction/ai-azure@5.15.0
  - @memberjunction/ai-bedrock@5.15.0
  - @memberjunction/ai-betty-bot@5.15.0
  - @memberjunction/ai-blackforestlabs@5.15.0
  - @memberjunction/ai-provider-bundle@5.15.0
  - @memberjunction/ai-cerebras@5.15.0
  - @memberjunction/ai-cohere@5.15.0
  - @memberjunction/ai-elevenlabs@5.15.0
  - @memberjunction/ai-fireworks@5.15.0
  - @memberjunction/ai-gemini@5.15.0
  - @memberjunction/ai-groq@5.15.0
  - @memberjunction/ai-heygen@5.15.0
  - @memberjunction/ai-lmstudio@5.15.0
  - @memberjunction/ai-local-embeddings@5.15.0
  - @memberjunction/ai-minimax@5.15.0
  - @memberjunction/ai-mistral@5.15.0
  - @memberjunction/ai-ollama@5.15.0
  - @memberjunction/ai-openai@5.15.0
  - @memberjunction/ai-openrouter@5.15.0
  - @memberjunction/ai-vectors-pinecone@5.15.0
  - @memberjunction/ai-vertex@5.15.0
  - @memberjunction/ai-zhipu@5.15.0
  - @memberjunction/ai-xai@5.15.0
  - @memberjunction/ai-agent-manager@5.15.0
  - @memberjunction/ai-agents@5.15.0
  - @memberjunction/ai-engine-base@5.15.0
  - @memberjunction/computer-use-engine@5.15.0
  - @memberjunction/ai-recommendations-rex@5.15.0
  - @memberjunction/ai-reranker@5.15.0
  - @memberjunction/actions-apollo@5.15.0
  - @memberjunction/actions-base@5.15.0
  - @memberjunction/actions-bizapps-accounting@5.15.0
  - @memberjunction/actions-bizapps-formbuilders@5.15.0
  - @memberjunction/actions-bizapps-lms@5.15.0
  - @memberjunction/actions-bizapps-social@5.15.0
  - @memberjunction/actions@5.15.0
  - @memberjunction/communication-types@5.15.0
  - @memberjunction/entity-communications-base@5.15.0
  - @memberjunction/communication-ms-graph@5.15.0
  - @memberjunction/communication-sendgrid@5.15.0
  - @memberjunction/content-autotagging@5.15.0
  - @memberjunction/doc-utils@5.15.0
  - @memberjunction/encryption@5.15.0
  - @memberjunction/integration-engine@5.15.0
  - @memberjunction/core-entities@5.15.0
  - @memberjunction/data-context-server@5.15.0
  - @memberjunction/queue@5.15.0
  - @memberjunction/server@5.15.0
  - @memberjunction/storage@5.15.0
  - @memberjunction/scheduling-actions@5.15.0
  - @memberjunction/scheduling-engine-base@5.15.0
  - @memberjunction/scheduling-engine@5.15.0
  - @memberjunction/templates@5.15.0
  - @memberjunction/testing-engine@5.15.0

## 5.14.0

### Patch Changes

- 69b5af4: Add TestQuerySQL resolver and client method for query execution testing, refactor CreateQueryResolver into QuerySystemUserResolver composing CodeGen-generated MJQuery\_ types, add lightweight query catalog for collision detection, unit tests for transitive template composition and ORDER BY stripping, and updated class registration manifests
- Updated dependencies [69b5af4]
- Updated dependencies [140fc6d]
- Updated dependencies [6489cd8]
  - @memberjunction/core@5.14.0
  - @memberjunction/server@5.14.0
  - @memberjunction/integration-connectors@5.14.0
  - @memberjunction/integration-engine@5.14.0
  - @memberjunction/ai-openai@5.14.0
  - @memberjunction/actions-base@5.14.0
  - @memberjunction/core-actions@5.14.0
  - @memberjunction/actions@5.14.0
  - @memberjunction/ai-agent-manager@5.14.0
  - @memberjunction/ai-agents@5.14.0
  - @memberjunction/ai-engine-base@5.14.0
  - @memberjunction/ai-core-plus@5.14.0
  - @memberjunction/computer-use-engine@5.14.0
  - @memberjunction/ai-recommendations-rex@5.14.0
  - @memberjunction/ai-vectors-pinecone@5.14.0
  - @memberjunction/ai-reranker@5.14.0
  - @memberjunction/actions-apollo@5.14.0
  - @memberjunction/actions-bizapps-accounting@5.14.0
  - @memberjunction/actions-bizapps-crm@5.14.0
  - @memberjunction/actions-bizapps-formbuilders@5.14.0
  - @memberjunction/actions-bizapps-lms@5.14.0
  - @memberjunction/actions-bizapps-social@5.14.0
  - @memberjunction/communication-types@5.14.0
  - @memberjunction/entity-communications-base@5.14.0
  - @memberjunction/communication-ms-graph@5.14.0
  - @memberjunction/communication-sendgrid@5.14.0
  - @memberjunction/content-autotagging@5.14.0
  - @memberjunction/doc-utils@5.14.0
  - @memberjunction/encryption@5.14.0
  - @memberjunction/integration-actions@5.14.0
  - @memberjunction/core-entities@5.14.0
  - @memberjunction/core-entities-server@5.14.0
  - @memberjunction/data-context-server@5.14.0
  - @memberjunction/queue@5.14.0
  - @memberjunction/storage@5.14.0
  - @memberjunction/scheduling-actions@5.14.0
  - @memberjunction/scheduling-engine-base@5.14.0
  - @memberjunction/scheduling-engine@5.14.0
  - @memberjunction/templates@5.14.0
  - @memberjunction/testing-engine@5.14.0
  - @memberjunction/ai-provider-bundle@5.14.0
  - @memberjunction/ai-minimax@5.14.0
  - @memberjunction/ai-openrouter@5.14.0
  - @memberjunction/ai-zhipu@5.14.0
  - @memberjunction/ai-xai@5.14.0
  - @memberjunction/ai-anthropic@5.14.0
  - @memberjunction/ai-azure@5.14.0
  - @memberjunction/ai-bedrock@5.14.0
  - @memberjunction/ai-betty-bot@5.14.0
  - @memberjunction/ai-blackforestlabs@5.14.0
  - @memberjunction/ai-cerebras@5.14.0
  - @memberjunction/ai-cohere@5.14.0
  - @memberjunction/ai-elevenlabs@5.14.0
  - @memberjunction/ai-fireworks@5.14.0
  - @memberjunction/ai-gemini@5.14.0
  - @memberjunction/ai-groq@5.14.0
  - @memberjunction/ai-heygen@5.14.0
  - @memberjunction/ai-lmstudio@5.14.0
  - @memberjunction/ai-local-embeddings@5.14.0
  - @memberjunction/ai-mistral@5.14.0
  - @memberjunction/ai-ollama@5.14.0
  - @memberjunction/ai-vertex@5.14.0

## 5.13.0

### Patch Changes

- 9474e4a: Fix transaction race condition in ExternalChangeDetection concurrent replay by creating per-save provider instances with independent transaction state, sharing the singleton's connection pool
- f72b538: Replace HookRegistry and DynamicPackageLoader with @RegisterClass + ClassFactory middleware pattern, and add GetResolverPaths() to BaseServerMiddleware for auto-discovery of middleware-contributed GraphQL resolvers
- Updated dependencies [f72b538]
- Updated dependencies [d0d9eba]
  - @memberjunction/core@5.13.0
  - @memberjunction/server@5.13.0
  - @memberjunction/core-actions@5.13.0
  - @memberjunction/ai-agent-manager@5.13.0
  - @memberjunction/ai-agents@5.13.0
  - @memberjunction/ai-engine-base@5.13.0
  - @memberjunction/ai-core-plus@5.13.0
  - @memberjunction/computer-use-engine@5.13.0
  - @memberjunction/ai-recommendations-rex@5.13.0
  - @memberjunction/ai-vectors-pinecone@5.13.0
  - @memberjunction/ai-reranker@5.13.0
  - @memberjunction/actions-apollo@5.13.0
  - @memberjunction/actions-base@5.13.0
  - @memberjunction/actions-bizapps-accounting@5.13.0
  - @memberjunction/actions-bizapps-crm@5.13.0
  - @memberjunction/actions-bizapps-formbuilders@5.13.0
  - @memberjunction/actions-bizapps-lms@5.13.0
  - @memberjunction/actions-bizapps-social@5.13.0
  - @memberjunction/actions@5.13.0
  - @memberjunction/communication-types@5.13.0
  - @memberjunction/entity-communications-base@5.13.0
  - @memberjunction/communication-ms-graph@5.13.0
  - @memberjunction/communication-sendgrid@5.13.0
  - @memberjunction/content-autotagging@5.13.0
  - @memberjunction/doc-utils@5.13.0
  - @memberjunction/encryption@5.13.0
  - @memberjunction/integration-actions@5.13.0
  - @memberjunction/integration-connectors@5.13.0
  - @memberjunction/integration-engine@5.13.0
  - @memberjunction/core-entities@5.13.0
  - @memberjunction/core-entities-server@5.13.0
  - @memberjunction/data-context-server@5.13.0
  - @memberjunction/queue@5.13.0
  - @memberjunction/storage@5.13.0
  - @memberjunction/scheduling-actions@5.13.0
  - @memberjunction/scheduling-engine-base@5.13.0
  - @memberjunction/scheduling-engine@5.13.0
  - @memberjunction/templates@5.13.0
  - @memberjunction/testing-engine@5.13.0
  - @memberjunction/ai-anthropic@5.13.0
  - @memberjunction/ai-azure@5.13.0
  - @memberjunction/ai-bedrock@5.13.0
  - @memberjunction/ai-betty-bot@5.13.0
  - @memberjunction/ai-blackforestlabs@5.13.0
  - @memberjunction/ai-cerebras@5.13.0
  - @memberjunction/ai-cohere@5.13.0
  - @memberjunction/ai-elevenlabs@5.13.0
  - @memberjunction/ai-fireworks@5.13.0
  - @memberjunction/ai-gemini@5.13.0
  - @memberjunction/ai-groq@5.13.0
  - @memberjunction/ai-heygen@5.13.0
  - @memberjunction/ai-lmstudio@5.13.0
  - @memberjunction/ai-local-embeddings@5.13.0
  - @memberjunction/ai-minimax@5.13.0
  - @memberjunction/ai-mistral@5.13.0
  - @memberjunction/ai-ollama@5.13.0
  - @memberjunction/ai-openai@5.13.0
  - @memberjunction/ai-openrouter@5.13.0
  - @memberjunction/ai-vertex@5.13.0
  - @memberjunction/ai-zhipu@5.13.0
  - @memberjunction/ai-xai@5.13.0
  - @memberjunction/ai-provider-bundle@5.13.0

## 5.12.0

### Minor Changes

- 1e5d181: migration

### Patch Changes

- 7def002: Fix ExternalChangeDetection unquoted string IDs and log spam, add /healthcheck endpoint before auth middleware, return TechnicalDescription in CreateQuery/UpdateQuery mutations, and improve MJCLI config validation errors with env var hints
- Updated dependencies [6f9350c]
- Updated dependencies [05f19ff]
- Updated dependencies [c21c28c]
- Updated dependencies [257512b]
- Updated dependencies [7def002]
- Updated dependencies [93a9f7d]
- Updated dependencies [492de8e]
- Updated dependencies [d92502e]
- Updated dependencies [1567293]
- Updated dependencies [1e5d181]
  - @memberjunction/integration-actions@5.12.0
  - @memberjunction/integration-connectors@5.12.0
  - @memberjunction/integration-engine@5.12.0
  - @memberjunction/core@5.12.0
  - @memberjunction/core-actions@5.12.0
  - @memberjunction/core-entities-server@5.12.0
  - @memberjunction/server@5.12.0
  - @memberjunction/ai-agents@5.12.0
  - @memberjunction/ai-azure@5.12.0
  - @memberjunction/ai-bedrock@5.12.0
  - @memberjunction/core-entities@5.12.0
  - @memberjunction/scheduling-engine@5.12.0
  - @memberjunction/ai-agent-manager@5.12.0
  - @memberjunction/ai-engine-base@5.12.0
  - @memberjunction/ai-core-plus@5.12.0
  - @memberjunction/computer-use-engine@5.12.0
  - @memberjunction/ai-recommendations-rex@5.12.0
  - @memberjunction/ai-vectors-pinecone@5.12.0
  - @memberjunction/ai-reranker@5.12.0
  - @memberjunction/actions-apollo@5.12.0
  - @memberjunction/actions-base@5.12.0
  - @memberjunction/actions-bizapps-accounting@5.12.0
  - @memberjunction/actions-bizapps-crm@5.12.0
  - @memberjunction/actions-bizapps-formbuilders@5.12.0
  - @memberjunction/actions-bizapps-lms@5.12.0
  - @memberjunction/actions-bizapps-social@5.12.0
  - @memberjunction/actions@5.12.0
  - @memberjunction/communication-types@5.12.0
  - @memberjunction/entity-communications-base@5.12.0
  - @memberjunction/communication-ms-graph@5.12.0
  - @memberjunction/communication-sendgrid@5.12.0
  - @memberjunction/content-autotagging@5.12.0
  - @memberjunction/doc-utils@5.12.0
  - @memberjunction/encryption@5.12.0
  - @memberjunction/data-context-server@5.12.0
  - @memberjunction/queue@5.12.0
  - @memberjunction/storage@5.12.0
  - @memberjunction/scheduling-actions@5.12.0
  - @memberjunction/scheduling-engine-base@5.12.0
  - @memberjunction/templates@5.12.0
  - @memberjunction/testing-engine@5.12.0
  - @memberjunction/ai-provider-bundle@5.12.0
  - @memberjunction/ai-anthropic@5.12.0
  - @memberjunction/ai-betty-bot@5.12.0
  - @memberjunction/ai-blackforestlabs@5.12.0
  - @memberjunction/ai-cerebras@5.12.0
  - @memberjunction/ai-cohere@5.12.0
  - @memberjunction/ai-elevenlabs@5.12.0
  - @memberjunction/ai-fireworks@5.12.0
  - @memberjunction/ai-gemini@5.12.0
  - @memberjunction/ai-groq@5.12.0
  - @memberjunction/ai-heygen@5.12.0
  - @memberjunction/ai-lmstudio@5.12.0
  - @memberjunction/ai-local-embeddings@5.12.0
  - @memberjunction/ai-minimax@5.12.0
  - @memberjunction/ai-mistral@5.12.0
  - @memberjunction/ai-ollama@5.12.0
  - @memberjunction/ai-openai@5.12.0
  - @memberjunction/ai-openrouter@5.12.0
  - @memberjunction/ai-vertex@5.12.0
  - @memberjunction/ai-zhipu@5.12.0
  - @memberjunction/ai-xai@5.12.0

## 5.11.0

### Patch Changes

- Updated dependencies [a4c3c81]
- Updated dependencies [0dca9db]
  - @memberjunction/core@5.11.0
  - @memberjunction/ai-agents@5.11.0
  - @memberjunction/server@5.11.0
  - @memberjunction/ai-agent-manager@5.11.0
  - @memberjunction/ai-engine-base@5.11.0
  - @memberjunction/ai-core-plus@5.11.0
  - @memberjunction/computer-use-engine@5.11.0
  - @memberjunction/ai-recommendations-rex@5.11.0
  - @memberjunction/ai-vectors-pinecone@5.11.0
  - @memberjunction/ai-reranker@5.11.0
  - @memberjunction/actions-apollo@5.11.0
  - @memberjunction/actions-base@5.11.0
  - @memberjunction/actions-bizapps-accounting@5.11.0
  - @memberjunction/actions-bizapps-crm@5.11.0
  - @memberjunction/actions-bizapps-formbuilders@5.11.0
  - @memberjunction/actions-bizapps-lms@5.11.0
  - @memberjunction/actions-bizapps-social@5.11.0
  - @memberjunction/core-actions@5.11.0
  - @memberjunction/actions@5.11.0
  - @memberjunction/communication-types@5.11.0
  - @memberjunction/entity-communications-base@5.11.0
  - @memberjunction/communication-ms-graph@5.11.0
  - @memberjunction/communication-sendgrid@5.11.0
  - @memberjunction/content-autotagging@5.11.0
  - @memberjunction/doc-utils@5.11.0
  - @memberjunction/encryption@5.11.0
  - @memberjunction/integration-connectors@5.11.0
  - @memberjunction/integration-engine@5.11.0
  - @memberjunction/core-entities@5.11.0
  - @memberjunction/core-entities-server@5.11.0
  - @memberjunction/data-context-server@5.11.0
  - @memberjunction/queue@5.11.0
  - @memberjunction/storage@5.11.0
  - @memberjunction/scheduling-actions@5.11.0
  - @memberjunction/scheduling-engine-base@5.11.0
  - @memberjunction/scheduling-engine@5.11.0
  - @memberjunction/templates@5.11.0
  - @memberjunction/testing-engine@5.11.0
  - @memberjunction/ai-provider-bundle@5.11.0
  - @memberjunction/ai-anthropic@5.11.0
  - @memberjunction/ai-azure@5.11.0
  - @memberjunction/ai-bedrock@5.11.0
  - @memberjunction/ai-betty-bot@5.11.0
  - @memberjunction/ai-blackforestlabs@5.11.0
  - @memberjunction/ai-cerebras@5.11.0
  - @memberjunction/ai-cohere@5.11.0
  - @memberjunction/ai-elevenlabs@5.11.0
  - @memberjunction/ai-fireworks@5.11.0
  - @memberjunction/ai-gemini@5.11.0
  - @memberjunction/ai-groq@5.11.0
  - @memberjunction/ai-heygen@5.11.0
  - @memberjunction/ai-lmstudio@5.11.0
  - @memberjunction/ai-local-embeddings@5.11.0
  - @memberjunction/ai-minimax@5.11.0
  - @memberjunction/ai-mistral@5.11.0
  - @memberjunction/ai-ollama@5.11.0
  - @memberjunction/ai-openai@5.11.0
  - @memberjunction/ai-openrouter@5.11.0
  - @memberjunction/ai-vertex@5.11.0
  - @memberjunction/ai-zhipu@5.11.0
  - @memberjunction/ai-xai@5.11.0

## 5.10.1

### Patch Changes

- @memberjunction/ai-agent-manager@5.10.1
- @memberjunction/ai-agents@5.10.1
- @memberjunction/ai-engine-base@5.10.1
- @memberjunction/ai-core-plus@5.10.1
- @memberjunction/computer-use-engine@5.10.1
- @memberjunction/ai-anthropic@5.10.1
- @memberjunction/ai-azure@5.10.1
- @memberjunction/ai-bedrock@5.10.1
- @memberjunction/ai-betty-bot@5.10.1
- @memberjunction/ai-blackforestlabs@5.10.1
- @memberjunction/ai-provider-bundle@5.10.1
- @memberjunction/ai-cerebras@5.10.1
- @memberjunction/ai-cohere@5.10.1
- @memberjunction/ai-elevenlabs@5.10.1
- @memberjunction/ai-fireworks@5.10.1
- @memberjunction/ai-gemini@5.10.1
- @memberjunction/ai-groq@5.10.1
- @memberjunction/ai-heygen@5.10.1
- @memberjunction/ai-lmstudio@5.10.1
- @memberjunction/ai-local-embeddings@5.10.1
- @memberjunction/ai-minimax@5.10.1
- @memberjunction/ai-mistral@5.10.1
- @memberjunction/ai-ollama@5.10.1
- @memberjunction/ai-openai@5.10.1
- @memberjunction/ai-openrouter@5.10.1
- @memberjunction/ai-recommendations-rex@5.10.1
- @memberjunction/ai-vectors-pinecone@5.10.1
- @memberjunction/ai-vertex@5.10.1
- @memberjunction/ai-zhipu@5.10.1
- @memberjunction/ai-xai@5.10.1
- @memberjunction/ai-reranker@5.10.1
- @memberjunction/actions-apollo@5.10.1
- @memberjunction/actions-base@5.10.1
- @memberjunction/actions-bizapps-accounting@5.10.1
- @memberjunction/actions-bizapps-crm@5.10.1
- @memberjunction/actions-bizapps-formbuilders@5.10.1
- @memberjunction/actions-bizapps-lms@5.10.1
- @memberjunction/actions-bizapps-social@5.10.1
- @memberjunction/core-actions@5.10.1
- @memberjunction/actions@5.10.1
- @memberjunction/communication-types@5.10.1
- @memberjunction/entity-communications-base@5.10.1
- @memberjunction/communication-ms-graph@5.10.1
- @memberjunction/communication-sendgrid@5.10.1
- @memberjunction/content-autotagging@5.10.1
- @memberjunction/doc-utils@5.10.1
- @memberjunction/encryption@5.10.1
- @memberjunction/integration-connectors@5.10.1
- @memberjunction/integration-engine@5.10.1
- @memberjunction/core@5.10.1
- @memberjunction/core-entities@5.10.1
- @memberjunction/core-entities-server@5.10.1
- @memberjunction/data-context-server@5.10.1
- @memberjunction/queue@5.10.1
- @memberjunction/server@5.10.1
- @memberjunction/storage@5.10.1
- @memberjunction/scheduling-actions@5.10.1
- @memberjunction/scheduling-engine-base@5.10.1
- @memberjunction/scheduling-engine@5.10.1
- @memberjunction/templates@5.10.1
- @memberjunction/testing-engine@5.10.1

## 5.10.0

### Patch Changes

- Updated dependencies [f2df653]
- Updated dependencies [4e298b7]
- Updated dependencies [98e9f15]
- Updated dependencies [5ce18ff]
- Updated dependencies [75dd36b]
  - @memberjunction/core@5.10.0
  - @memberjunction/core-entities@5.10.0
  - @memberjunction/server@5.10.0
  - @memberjunction/ai-engine-base@5.10.0
  - @memberjunction/ai-agent-manager@5.10.0
  - @memberjunction/ai-agents@5.10.0
  - @memberjunction/ai-core-plus@5.10.0
  - @memberjunction/computer-use-engine@5.10.0
  - @memberjunction/ai-recommendations-rex@5.10.0
  - @memberjunction/ai-vectors-pinecone@5.10.0
  - @memberjunction/ai-reranker@5.10.0
  - @memberjunction/actions-apollo@5.10.0
  - @memberjunction/actions-base@5.10.0
  - @memberjunction/actions-bizapps-accounting@5.10.0
  - @memberjunction/actions-bizapps-crm@5.10.0
  - @memberjunction/actions-bizapps-formbuilders@5.10.0
  - @memberjunction/actions-bizapps-lms@5.10.0
  - @memberjunction/actions-bizapps-social@5.10.0
  - @memberjunction/core-actions@5.10.0
  - @memberjunction/actions@5.10.0
  - @memberjunction/communication-types@5.10.0
  - @memberjunction/entity-communications-base@5.10.0
  - @memberjunction/communication-ms-graph@5.10.0
  - @memberjunction/communication-sendgrid@5.10.0
  - @memberjunction/content-autotagging@5.10.0
  - @memberjunction/doc-utils@5.10.0
  - @memberjunction/encryption@5.10.0
  - @memberjunction/integration-connectors@5.10.0
  - @memberjunction/integration-engine@5.10.0
  - @memberjunction/core-entities-server@5.10.0
  - @memberjunction/data-context-server@5.10.0
  - @memberjunction/queue@5.10.0
  - @memberjunction/storage@5.10.0
  - @memberjunction/scheduling-actions@5.10.0
  - @memberjunction/scheduling-engine-base@5.10.0
  - @memberjunction/scheduling-engine@5.10.0
  - @memberjunction/templates@5.10.0
  - @memberjunction/testing-engine@5.10.0
  - @memberjunction/ai-provider-bundle@5.10.0
  - @memberjunction/ai-anthropic@5.10.0
  - @memberjunction/ai-azure@5.10.0
  - @memberjunction/ai-bedrock@5.10.0
  - @memberjunction/ai-betty-bot@5.10.0
  - @memberjunction/ai-blackforestlabs@5.10.0
  - @memberjunction/ai-cerebras@5.10.0
  - @memberjunction/ai-cohere@5.10.0
  - @memberjunction/ai-elevenlabs@5.10.0
  - @memberjunction/ai-fireworks@5.10.0
  - @memberjunction/ai-gemini@5.10.0
  - @memberjunction/ai-groq@5.10.0
  - @memberjunction/ai-heygen@5.10.0
  - @memberjunction/ai-lmstudio@5.10.0
  - @memberjunction/ai-local-embeddings@5.10.0
  - @memberjunction/ai-minimax@5.10.0
  - @memberjunction/ai-mistral@5.10.0
  - @memberjunction/ai-ollama@5.10.0
  - @memberjunction/ai-openai@5.10.0
  - @memberjunction/ai-openrouter@5.10.0
  - @memberjunction/ai-vertex@5.10.0
  - @memberjunction/ai-zhipu@5.10.0
  - @memberjunction/ai-xai@5.10.0

## 5.9.0

### Patch Changes

- Updated dependencies [c6a0df2]
- Updated dependencies [89b6abe]
- Updated dependencies [194ddf2]
  - @memberjunction/core-actions@5.9.0
  - @memberjunction/core-entities@5.9.0
  - @memberjunction/integration-connectors@5.9.0
  - @memberjunction/integration-engine@5.9.0
  - @memberjunction/core@5.9.0
  - @memberjunction/server@5.9.0
  - @memberjunction/ai-agent-manager@5.9.0
  - @memberjunction/ai-agents@5.9.0
  - @memberjunction/ai-engine-base@5.9.0
  - @memberjunction/ai-core-plus@5.9.0
  - @memberjunction/computer-use-engine@5.9.0
  - @memberjunction/ai-recommendations-rex@5.9.0
  - @memberjunction/ai-reranker@5.9.0
  - @memberjunction/actions-apollo@5.9.0
  - @memberjunction/actions-base@5.9.0
  - @memberjunction/actions-bizapps-accounting@5.9.0
  - @memberjunction/actions-bizapps-crm@5.9.0
  - @memberjunction/actions-bizapps-formbuilders@5.9.0
  - @memberjunction/actions-bizapps-lms@5.9.0
  - @memberjunction/actions-bizapps-social@5.9.0
  - @memberjunction/actions@5.9.0
  - @memberjunction/communication-types@5.9.0
  - @memberjunction/entity-communications-base@5.9.0
  - @memberjunction/communication-ms-graph@5.9.0
  - @memberjunction/communication-sendgrid@5.9.0
  - @memberjunction/content-autotagging@5.9.0
  - @memberjunction/doc-utils@5.9.0
  - @memberjunction/encryption@5.9.0
  - @memberjunction/core-entities-server@5.9.0
  - @memberjunction/queue@5.9.0
  - @memberjunction/storage@5.9.0
  - @memberjunction/scheduling-actions@5.9.0
  - @memberjunction/scheduling-engine-base@5.9.0
  - @memberjunction/scheduling-engine@5.9.0
  - @memberjunction/templates@5.9.0
  - @memberjunction/testing-engine@5.9.0
  - @memberjunction/ai-anthropic@5.9.0
  - @memberjunction/ai-azure@5.9.0
  - @memberjunction/ai-bedrock@5.9.0
  - @memberjunction/ai-betty-bot@5.9.0
  - @memberjunction/ai-blackforestlabs@5.9.0
  - @memberjunction/ai-cerebras@5.9.0
  - @memberjunction/ai-cohere@5.9.0
  - @memberjunction/ai-elevenlabs@5.9.0
  - @memberjunction/ai-fireworks@5.9.0
  - @memberjunction/ai-gemini@5.9.0
  - @memberjunction/ai-groq@5.9.0
  - @memberjunction/ai-heygen@5.9.0
  - @memberjunction/ai-lmstudio@5.9.0
  - @memberjunction/ai-local-embeddings@5.9.0
  - @memberjunction/ai-minimax@5.9.0
  - @memberjunction/ai-mistral@5.9.0
  - @memberjunction/ai-ollama@5.9.0
  - @memberjunction/ai-openai@5.9.0
  - @memberjunction/ai-openrouter@5.9.0
  - @memberjunction/ai-vectors-pinecone@5.9.0
  - @memberjunction/ai-vertex@5.9.0
  - @memberjunction/ai-zhipu@5.9.0
  - @memberjunction/ai-xai@5.9.0
  - @memberjunction/data-context-server@5.9.0
  - @memberjunction/ai-provider-bundle@5.9.0

## 5.8.0

### Patch Changes

- Updated dependencies [064cf3a]
- Updated dependencies [4b26456]
- Updated dependencies [0753249]
  - @memberjunction/server@5.8.0
  - @memberjunction/actions-bizapps-lms@5.8.0
  - @memberjunction/core@5.8.0
  - @memberjunction/ai-agent-manager@5.8.0
  - @memberjunction/ai-agents@5.8.0
  - @memberjunction/ai-engine-base@5.8.0
  - @memberjunction/ai-core-plus@5.8.0
  - @memberjunction/ai-reranker@5.8.0
  - @memberjunction/actions-apollo@5.8.0
  - @memberjunction/actions-base@5.8.0
  - @memberjunction/actions-bizapps-accounting@5.8.0
  - @memberjunction/actions-bizapps-crm@5.8.0
  - @memberjunction/actions-bizapps-formbuilders@5.8.0
  - @memberjunction/actions-bizapps-social@5.8.0
  - @memberjunction/core-actions@5.8.0
  - @memberjunction/actions@5.8.0
  - @memberjunction/communication-types@5.8.0
  - @memberjunction/entity-communications-base@5.8.0
  - @memberjunction/communication-ms-graph@5.8.0
  - @memberjunction/communication-sendgrid@5.8.0
  - @memberjunction/content-autotagging@5.8.0
  - @memberjunction/doc-utils@5.8.0
  - @memberjunction/encryption@5.8.0
  - @memberjunction/core-entities@5.8.0
  - @memberjunction/core-entities-server@5.8.0
  - @memberjunction/data-context-server@5.8.0
  - @memberjunction/queue@5.8.0
  - @memberjunction/storage@5.8.0
  - @memberjunction/scheduling-actions@5.8.0
  - @memberjunction/scheduling-engine-base@5.8.0
  - @memberjunction/scheduling-engine@5.8.0
  - @memberjunction/templates@5.8.0
  - @memberjunction/testing-engine@5.8.0
  - @memberjunction/ai-provider-bundle@5.8.0

## 5.7.0

### Patch Changes

- Updated dependencies [f52e156]
- Updated dependencies [642c4df]
  - @memberjunction/ai-agents@5.7.0
  - @memberjunction/core@5.7.0
  - @memberjunction/ai-engine-base@5.7.0
  - @memberjunction/ai-core-plus@5.7.0
  - @memberjunction/ai-reranker@5.7.0
  - @memberjunction/core-actions@5.7.0
  - @memberjunction/actions@5.7.0
  - @memberjunction/communication-ms-graph@5.7.0
  - @memberjunction/content-autotagging@5.7.0
  - @memberjunction/core-entities@5.7.0
  - @memberjunction/core-entities-server@5.7.0
  - @memberjunction/queue@5.7.0
  - @memberjunction/server@5.7.0
  - @memberjunction/templates@5.7.0
  - @memberjunction/testing-engine@5.7.0
  - @memberjunction/ai-agent-manager@5.7.0
  - @memberjunction/scheduling-engine@5.7.0
  - @memberjunction/actions-apollo@5.7.0
  - @memberjunction/actions-base@5.7.0
  - @memberjunction/actions-bizapps-accounting@5.7.0
  - @memberjunction/actions-bizapps-crm@5.7.0
  - @memberjunction/actions-bizapps-formbuilders@5.7.0
  - @memberjunction/actions-bizapps-lms@5.7.0
  - @memberjunction/actions-bizapps-social@5.7.0
  - @memberjunction/communication-types@5.7.0
  - @memberjunction/entity-communications-base@5.7.0
  - @memberjunction/communication-sendgrid@5.7.0
  - @memberjunction/doc-utils@5.7.0
  - @memberjunction/encryption@5.7.0
  - @memberjunction/data-context-server@5.7.0
  - @memberjunction/storage@5.7.0
  - @memberjunction/scheduling-actions@5.7.0
  - @memberjunction/scheduling-engine-base@5.7.0
  - @memberjunction/ai-provider-bundle@5.7.0

## 5.6.0

### Patch Changes

- Updated dependencies [4547d05]
- Updated dependencies [cf9ac82]
- Updated dependencies [76eaabc]
  - @memberjunction/core@5.6.0
  - @memberjunction/core-actions@5.6.0
  - @memberjunction/ai-agent-manager@5.6.0
  - @memberjunction/ai-agents@5.6.0
  - @memberjunction/ai-engine-base@5.6.0
  - @memberjunction/ai-core-plus@5.6.0
  - @memberjunction/ai-reranker@5.6.0
  - @memberjunction/actions-apollo@5.6.0
  - @memberjunction/actions-base@5.6.0
  - @memberjunction/actions-bizapps-accounting@5.6.0
  - @memberjunction/actions-bizapps-crm@5.6.0
  - @memberjunction/actions-bizapps-formbuilders@5.6.0
  - @memberjunction/actions-bizapps-lms@5.6.0
  - @memberjunction/actions-bizapps-social@5.6.0
  - @memberjunction/actions@5.6.0
  - @memberjunction/communication-types@5.6.0
  - @memberjunction/entity-communications-base@5.6.0
  - @memberjunction/communication-ms-graph@5.6.0
  - @memberjunction/communication-sendgrid@5.6.0
  - @memberjunction/content-autotagging@5.6.0
  - @memberjunction/doc-utils@5.6.0
  - @memberjunction/encryption@5.6.0
  - @memberjunction/core-entities@5.6.0
  - @memberjunction/core-entities-server@5.6.0
  - @memberjunction/data-context-server@5.6.0
  - @memberjunction/queue@5.6.0
  - @memberjunction/server@5.6.0
  - @memberjunction/storage@5.6.0
  - @memberjunction/scheduling-actions@5.6.0
  - @memberjunction/scheduling-engine-base@5.6.0
  - @memberjunction/scheduling-engine@5.6.0
  - @memberjunction/templates@5.6.0
  - @memberjunction/testing-engine@5.6.0
  - @memberjunction/ai-provider-bundle@5.6.0

## 5.5.0

### Patch Changes

- a1648c5: Add MiniMax AI provider package, add MiniMax and Gemini 3.1 Pro models to AI model catalog, fix ng-conversations to prevent client from overwriting server-completed conversation details, and align metadata files with SQL logger output to prevent phantom mj-sync updates
- df2457c: no migration, just small code changes
- Updated dependencies [2b1d842]
- Updated dependencies [a1648c5]
- Updated dependencies [7ca2459]
- Updated dependencies [0bbefcd]
- Updated dependencies [2973c64]
- Updated dependencies [ee9f788]
- Updated dependencies [df2457c]
  - @memberjunction/core@5.5.0
  - @memberjunction/ai-provider-bundle@5.5.0
  - @memberjunction/ai-agents@5.5.0
  - @memberjunction/server@5.5.0
  - @memberjunction/ai-agent-manager@5.5.0
  - @memberjunction/core-entities@5.5.0
  - @memberjunction/core-entities-server@5.5.0
  - @memberjunction/ai-engine-base@5.5.0
  - @memberjunction/ai-core-plus@5.5.0
  - @memberjunction/ai-reranker@5.5.0
  - @memberjunction/actions-apollo@5.5.0
  - @memberjunction/actions-base@5.5.0
  - @memberjunction/actions-bizapps-accounting@5.5.0
  - @memberjunction/actions-bizapps-crm@5.5.0
  - @memberjunction/actions-bizapps-formbuilders@5.5.0
  - @memberjunction/actions-bizapps-lms@5.5.0
  - @memberjunction/actions-bizapps-social@5.5.0
  - @memberjunction/core-actions@5.5.0
  - @memberjunction/actions@5.5.0
  - @memberjunction/communication-types@5.5.0
  - @memberjunction/entity-communications-base@5.5.0
  - @memberjunction/communication-ms-graph@5.5.0
  - @memberjunction/communication-sendgrid@5.5.0
  - @memberjunction/content-autotagging@5.5.0
  - @memberjunction/doc-utils@5.5.0
  - @memberjunction/encryption@5.5.0
  - @memberjunction/data-context-server@5.5.0
  - @memberjunction/queue@5.5.0
  - @memberjunction/storage@5.5.0
  - @memberjunction/scheduling-actions@5.5.0
  - @memberjunction/scheduling-engine-base@5.5.0
  - @memberjunction/scheduling-engine@5.5.0
  - @memberjunction/templates@5.5.0
  - @memberjunction/testing-engine@5.5.0

## 5.4.1

### Patch Changes

- @memberjunction/ai-agent-manager@5.4.1
- @memberjunction/ai-agents@5.4.1
- @memberjunction/ai-engine-base@5.4.1
- @memberjunction/ai-core-plus@5.4.1
- @memberjunction/ai-provider-bundle@5.4.1
- @memberjunction/ai-reranker@5.4.1
- @memberjunction/actions-apollo@5.4.1
- @memberjunction/actions-base@5.4.1
- @memberjunction/actions-bizapps-accounting@5.4.1
- @memberjunction/actions-bizapps-crm@5.4.1
- @memberjunction/actions-bizapps-formbuilders@5.4.1
- @memberjunction/actions-bizapps-lms@5.4.1
- @memberjunction/actions-bizapps-social@5.4.1
- @memberjunction/core-actions@5.4.1
- @memberjunction/actions@5.4.1
- @memberjunction/communication-types@5.4.1
- @memberjunction/entity-communications-base@5.4.1
- @memberjunction/communication-ms-graph@5.4.1
- @memberjunction/communication-sendgrid@5.4.1
- @memberjunction/content-autotagging@5.4.1
- @memberjunction/doc-utils@5.4.1
- @memberjunction/encryption@5.4.1
- @memberjunction/core@5.4.1
- @memberjunction/core-entities@5.4.1
- @memberjunction/core-entities-server@5.4.1
- @memberjunction/data-context-server@5.4.1
- @memberjunction/queue@5.4.1
- @memberjunction/server@5.4.1
- @memberjunction/storage@5.4.1
- @memberjunction/scheduling-actions@5.4.1
- @memberjunction/scheduling-engine-base@5.4.1
- @memberjunction/scheduling-engine@5.4.1
- @memberjunction/templates@5.4.1
- @memberjunction/testing-engine@5.4.1

## 5.4.0

### Patch Changes

- c9a760c: no migration
- Updated dependencies [8a11457]
- Updated dependencies [c9a760c]
- Updated dependencies [bc993b8]
- Updated dependencies [cde53a9]
- Updated dependencies [9604926]
  - @memberjunction/server@5.4.0
  - @memberjunction/core-entities@5.4.0
  - @memberjunction/ai-agents@5.4.0
  - @memberjunction/actions-bizapps-lms@5.4.0
  - @memberjunction/ai-agent-manager@5.4.0
  - @memberjunction/ai-engine-base@5.4.0
  - @memberjunction/ai-core-plus@5.4.0
  - @memberjunction/ai-reranker@5.4.0
  - @memberjunction/actions-apollo@5.4.0
  - @memberjunction/actions-base@5.4.0
  - @memberjunction/actions-bizapps-accounting@5.4.0
  - @memberjunction/actions-bizapps-crm@5.4.0
  - @memberjunction/actions-bizapps-formbuilders@5.4.0
  - @memberjunction/actions-bizapps-social@5.4.0
  - @memberjunction/core-actions@5.4.0
  - @memberjunction/actions@5.4.0
  - @memberjunction/communication-types@5.4.0
  - @memberjunction/entity-communications-base@5.4.0
  - @memberjunction/communication-ms-graph@5.4.0
  - @memberjunction/communication-sendgrid@5.4.0
  - @memberjunction/content-autotagging@5.4.0
  - @memberjunction/doc-utils@5.4.0
  - @memberjunction/encryption@5.4.0
  - @memberjunction/core-entities-server@5.4.0
  - @memberjunction/queue@5.4.0
  - @memberjunction/storage@5.4.0
  - @memberjunction/scheduling-actions@5.4.0
  - @memberjunction/scheduling-engine-base@5.4.0
  - @memberjunction/scheduling-engine@5.4.0
  - @memberjunction/templates@5.4.0
  - @memberjunction/testing-engine@5.4.0
  - @memberjunction/ai-provider-bundle@5.4.0
  - @memberjunction/data-context-server@5.4.0
  - @memberjunction/core@5.4.0

## 5.3.1

### Patch Changes

- @memberjunction/server@5.3.1
- @memberjunction/ai-agent-manager@5.3.1
- @memberjunction/ai-agents@5.3.1
- @memberjunction/ai-engine-base@5.3.1
- @memberjunction/ai-core-plus@5.3.1
- @memberjunction/ai-provider-bundle@5.3.1
- @memberjunction/ai-reranker@5.3.1
- @memberjunction/actions-apollo@5.3.1
- @memberjunction/actions-base@5.3.1
- @memberjunction/actions-bizapps-accounting@5.3.1
- @memberjunction/actions-bizapps-crm@5.3.1
- @memberjunction/actions-bizapps-formbuilders@5.3.1
- @memberjunction/actions-bizapps-lms@5.3.1
- @memberjunction/actions-bizapps-social@5.3.1
- @memberjunction/core-actions@5.3.1
- @memberjunction/actions@5.3.1
- @memberjunction/communication-types@5.3.1
- @memberjunction/entity-communications-base@5.3.1
- @memberjunction/communication-ms-graph@5.3.1
- @memberjunction/communication-sendgrid@5.3.1
- @memberjunction/content-autotagging@5.3.1
- @memberjunction/doc-utils@5.3.1
- @memberjunction/encryption@5.3.1
- @memberjunction/core@5.3.1
- @memberjunction/core-entities@5.3.1
- @memberjunction/core-entities-server@5.3.1
- @memberjunction/data-context-server@5.3.1
- @memberjunction/queue@5.3.1
- @memberjunction/storage@5.3.1
- @memberjunction/scheduling-actions@5.3.1
- @memberjunction/scheduling-engine-base@5.3.1
- @memberjunction/scheduling-engine@5.3.1
- @memberjunction/templates@5.3.1
- @memberjunction/testing-engine@5.3.1

## 5.3.0

### Patch Changes

- Updated dependencies [a6aea29]
- Updated dependencies [ebf057a]
- Updated dependencies [1692c53]
  - @memberjunction/server@5.3.0
  - @memberjunction/ai-agents@5.3.0
  - @memberjunction/core-entities@5.3.0
  - @memberjunction/ai-agent-manager@5.3.0
  - @memberjunction/core-actions@5.3.0
  - @memberjunction/scheduling-engine@5.3.0
  - @memberjunction/testing-engine@5.3.0
  - @memberjunction/ai-engine-base@5.3.0
  - @memberjunction/ai-core-plus@5.3.0
  - @memberjunction/ai-reranker@5.3.0
  - @memberjunction/actions-apollo@5.3.0
  - @memberjunction/actions-base@5.3.0
  - @memberjunction/actions-bizapps-accounting@5.3.0
  - @memberjunction/actions-bizapps-crm@5.3.0
  - @memberjunction/actions-bizapps-formbuilders@5.3.0
  - @memberjunction/actions-bizapps-lms@5.3.0
  - @memberjunction/actions-bizapps-social@5.3.0
  - @memberjunction/actions@5.3.0
  - @memberjunction/communication-types@5.3.0
  - @memberjunction/entity-communications-base@5.3.0
  - @memberjunction/communication-ms-graph@5.3.0
  - @memberjunction/communication-sendgrid@5.3.0
  - @memberjunction/content-autotagging@5.3.0
  - @memberjunction/doc-utils@5.3.0
  - @memberjunction/encryption@5.3.0
  - @memberjunction/core-entities-server@5.3.0
  - @memberjunction/queue@5.3.0
  - @memberjunction/storage@5.3.0
  - @memberjunction/scheduling-actions@5.3.0
  - @memberjunction/scheduling-engine-base@5.3.0
  - @memberjunction/templates@5.3.0
  - @memberjunction/ai-provider-bundle@5.3.0
  - @memberjunction/data-context-server@5.3.0
  - @memberjunction/core@5.3.0

## 5.2.0

### Patch Changes

- 5e5fab6: Standardize entity subclass naming with MJ-prefix rename map in CodeGen, update cross-package references to use new names, add share/edit/delete UI triggers to collections dashboard, add dbEncrypt CLI config, and fix stale entity name references in migration JSON config columns
- Updated dependencies [5e5fab6]
- Updated dependencies [06d889c]
- Updated dependencies [3542cb6]
  - @memberjunction/core-entities@5.2.0
  - @memberjunction/core-entities-server@5.2.0
  - @memberjunction/core@5.2.0
  - @memberjunction/server@5.2.0
  - @memberjunction/doc-utils@5.2.0
  - @memberjunction/ai-agent-manager@5.2.0
  - @memberjunction/ai-agents@5.2.0
  - @memberjunction/ai-engine-base@5.2.0
  - @memberjunction/ai-core-plus@5.2.0
  - @memberjunction/ai-reranker@5.2.0
  - @memberjunction/actions-base@5.2.0
  - @memberjunction/core-actions@5.2.0
  - @memberjunction/communication-types@5.2.0
  - @memberjunction/entity-communications-base@5.2.0
  - @memberjunction/scheduling-engine-base@5.2.0
  - @memberjunction/scheduling-engine@5.2.0
  - @memberjunction/templates@5.2.0
  - @memberjunction/actions-apollo@5.2.0
  - @memberjunction/actions-bizapps-accounting@5.2.0
  - @memberjunction/actions-bizapps-crm@5.2.0
  - @memberjunction/actions-bizapps-formbuilders@5.2.0
  - @memberjunction/actions-bizapps-lms@5.2.0
  - @memberjunction/actions-bizapps-social@5.2.0
  - @memberjunction/actions@5.2.0
  - @memberjunction/communication-ms-graph@5.2.0
  - @memberjunction/communication-sendgrid@5.2.0
  - @memberjunction/content-autotagging@5.2.0
  - @memberjunction/encryption@5.2.0
  - @memberjunction/queue@5.2.0
  - @memberjunction/storage@5.2.0
  - @memberjunction/scheduling-actions@5.2.0
  - @memberjunction/testing-engine@5.2.0
  - @memberjunction/data-context-server@5.2.0
  - @memberjunction/ai-provider-bundle@5.2.0

## 5.1.0

### Minor Changes

- 61079e9: Add Open App system for installing, managing, and removing third-party apps via `mj app` CLI commands. Includes manifest validation, dependency resolution, schema isolation, migration execution, npm package management, and config-manager integration.

### Patch Changes

- f426d43: Fix CodeGen to apply excludeSchemas filter consistently across all generators (TypeScript, Angular, GraphQL), not just SQL generation. Also adds cleanup for orphaned Angular entity form directories when entities are renamed or deleted.
  - @memberjunction/ai-agent-manager@5.1.0
  - @memberjunction/ai-agents@5.1.0
  - @memberjunction/ai-engine-base@5.1.0
  - @memberjunction/ai-core-plus@5.1.0
  - @memberjunction/ai-reranker@5.1.0
  - @memberjunction/actions-apollo@5.1.0
  - @memberjunction/actions-base@5.1.0
  - @memberjunction/actions-bizapps-accounting@5.1.0
  - @memberjunction/actions-bizapps-crm@5.1.0
  - @memberjunction/actions-bizapps-formbuilders@5.1.0
  - @memberjunction/actions-bizapps-lms@5.1.0
  - @memberjunction/actions-bizapps-social@5.1.0
  - @memberjunction/core-actions@5.1.0
  - @memberjunction/actions@5.1.0
  - @memberjunction/communication-types@5.1.0
  - @memberjunction/entity-communications-base@5.1.0
  - @memberjunction/communication-ms-graph@5.1.0
  - @memberjunction/communication-sendgrid@5.1.0
  - @memberjunction/content-autotagging@5.1.0
  - @memberjunction/doc-utils@5.1.0
  - @memberjunction/encryption@5.1.0
  - @memberjunction/core@5.1.0
  - @memberjunction/core-entities@5.1.0
  - @memberjunction/core-entities-server@5.1.0
  - @memberjunction/data-context-server@5.1.0
  - @memberjunction/queue@5.1.0
  - @memberjunction/server@5.1.0
  - @memberjunction/storage@5.1.0
  - @memberjunction/scheduling-actions@5.1.0
  - @memberjunction/scheduling-engine-base@5.1.0
  - @memberjunction/scheduling-engine@5.1.0
  - @memberjunction/templates@5.1.0
  - @memberjunction/testing-engine@5.1.0
  - @memberjunction/ai-provider-bundle@5.1.0

## 5.0.0

### Major Changes

- 4aa1b54: breaking changes due to class name updates/approach

### Patch Changes

- 786a390: Remove explicit 3.0 references in several areas
- 737b56b: Add SimpleQueryFieldInfo for query field lineage tracking in InteractiveComponents, sync DeleteOptionsInput fields with server schema in GraphQLDataProvider, and flatten tsconfig files in distribution for cleaner package builds
- Updated dependencies [786a390]
- Updated dependencies [737b56b]
- Updated dependencies [a3e7cb6]
- Updated dependencies [4aa1b54]
  - @memberjunction/communication-types@5.0.0
  - @memberjunction/server@5.0.0
  - @memberjunction/core@5.0.0
  - @memberjunction/core-entities@5.0.0
  - @memberjunction/ai-agent-manager@5.0.0
  - @memberjunction/ai-agents@5.0.0
  - @memberjunction/ai-engine-base@5.0.0
  - @memberjunction/ai-core-plus@5.0.0
  - @memberjunction/ai-provider-bundle@5.0.0
  - @memberjunction/ai-reranker@5.0.0
  - @memberjunction/actions-apollo@5.0.0
  - @memberjunction/actions-base@5.0.0
  - @memberjunction/actions-bizapps-accounting@5.0.0
  - @memberjunction/actions-bizapps-crm@5.0.0
  - @memberjunction/actions-bizapps-formbuilders@5.0.0
  - @memberjunction/actions-bizapps-lms@5.0.0
  - @memberjunction/actions-bizapps-social@5.0.0
  - @memberjunction/core-actions@5.0.0
  - @memberjunction/actions@5.0.0
  - @memberjunction/entity-communications-base@5.0.0
  - @memberjunction/communication-ms-graph@5.0.0
  - @memberjunction/communication-sendgrid@5.0.0
  - @memberjunction/content-autotagging@5.0.0
  - @memberjunction/doc-utils@5.0.0
  - @memberjunction/encryption@5.0.0
  - @memberjunction/core-entities-server@5.0.0
  - @memberjunction/data-context-server@5.0.0
  - @memberjunction/queue@5.0.0
  - @memberjunction/storage@5.0.0
  - @memberjunction/scheduling-actions@5.0.0
  - @memberjunction/scheduling-engine-base@5.0.0
  - @memberjunction/scheduling-engine@5.0.0
  - @memberjunction/templates@5.0.0
  - @memberjunction/testing-engine@5.0.0

## 4.4.0

### Patch Changes

- Updated dependencies [61079e9]
- Updated dependencies [c433302]
- Updated dependencies [bef7f69]
- Updated dependencies [3bab2cd]
  - @memberjunction/core@4.4.0
  - @memberjunction/communication-ms-graph@4.4.0
  - @memberjunction/ai-provider-bundle@4.4.0
  - @memberjunction/ai-agent-manager@4.4.0
  - @memberjunction/ai-agents@4.4.0
  - @memberjunction/ai-engine-base@4.4.0
  - @memberjunction/ai-core-plus@4.4.0
  - @memberjunction/ai-reranker@4.4.0
  - @memberjunction/actions-apollo@4.4.0
  - @memberjunction/actions-base@4.4.0
  - @memberjunction/actions-bizapps-accounting@4.4.0
  - @memberjunction/actions-bizapps-crm@4.4.0
  - @memberjunction/actions-bizapps-formbuilders@4.4.0
  - @memberjunction/actions-bizapps-lms@4.4.0
  - @memberjunction/actions-bizapps-social@4.4.0
  - @memberjunction/core-actions@4.4.0
  - @memberjunction/actions@4.4.0
  - @memberjunction/communication-types@4.4.0
  - @memberjunction/entity-communications-base@4.4.0
  - @memberjunction/communication-sendgrid@4.4.0
  - @memberjunction/content-autotagging@4.4.0
  - @memberjunction/doc-utils@4.4.0
  - @memberjunction/encryption@4.4.0
  - @memberjunction/core-entities@4.4.0
  - @memberjunction/core-entities-server@4.4.0
  - @memberjunction/data-context-server@4.4.0
  - @memberjunction/queue@4.4.0
  - @memberjunction/server@4.4.0
  - @memberjunction/storage@4.4.0
  - @memberjunction/scheduling-actions@4.4.0
  - @memberjunction/scheduling-engine-base@4.4.0
  - @memberjunction/scheduling-engine@4.4.0
  - @memberjunction/templates@4.4.0
  - @memberjunction/testing-engine@4.4.0

## 4.3.1

### Patch Changes

- @memberjunction/ai-agent-manager@4.3.1
- @memberjunction/ai-agents@4.3.1
- @memberjunction/ai-engine-base@4.3.1
- @memberjunction/ai-core-plus@4.3.1
- @memberjunction/ai-provider-bundle@4.3.1
- @memberjunction/ai-reranker@4.3.1
- @memberjunction/actions-apollo@4.3.1
- @memberjunction/actions-base@4.3.1
- @memberjunction/actions-bizapps-accounting@4.3.1
- @memberjunction/actions-bizapps-crm@4.3.1
- @memberjunction/actions-bizapps-formbuilders@4.3.1
- @memberjunction/actions-bizapps-lms@4.3.1
- @memberjunction/actions-bizapps-social@4.3.1
- @memberjunction/core-actions@4.3.1
- @memberjunction/actions@4.3.1
- @memberjunction/communication-types@4.3.1
- @memberjunction/entity-communications-base@4.3.1
- @memberjunction/communication-ms-graph@4.3.1
- @memberjunction/communication-sendgrid@4.3.1
- @memberjunction/content-autotagging@4.3.1
- @memberjunction/doc-utils@4.3.1
- @memberjunction/encryption@4.3.1
- @memberjunction/core@4.3.1
- @memberjunction/core-entities@4.3.1
- @memberjunction/core-entities-server@4.3.1
- @memberjunction/data-context-server@4.3.1
- @memberjunction/queue@4.3.1
- @memberjunction/server@4.3.1
- @memberjunction/storage@4.3.1
- @memberjunction/scheduling-actions@4.3.1
- @memberjunction/scheduling-engine-base@4.3.1
- @memberjunction/scheduling-engine@4.3.1
- @memberjunction/templates@4.3.1
- @memberjunction/testing-engine@4.3.1

## 4.3.0

### Patch Changes

- Updated dependencies [6f4d33f]
- Updated dependencies [564e1af]
  - @memberjunction/ai-agents@4.3.0
  - @memberjunction/core@4.3.0
  - @memberjunction/core-entities@4.3.0
  - @memberjunction/server@4.3.0
  - @memberjunction/ai-agent-manager@4.3.0
  - @memberjunction/core-actions@4.3.0
  - @memberjunction/scheduling-engine@4.3.0
  - @memberjunction/testing-engine@4.3.0
  - @memberjunction/ai-engine-base@4.3.0
  - @memberjunction/ai-core-plus@4.3.0
  - @memberjunction/ai-reranker@4.3.0
  - @memberjunction/actions-apollo@4.3.0
  - @memberjunction/actions-base@4.3.0
  - @memberjunction/actions-bizapps-accounting@4.3.0
  - @memberjunction/actions-bizapps-crm@4.3.0
  - @memberjunction/actions-bizapps-formbuilders@4.3.0
  - @memberjunction/actions-bizapps-lms@4.3.0
  - @memberjunction/actions-bizapps-social@4.3.0
  - @memberjunction/actions@4.3.0
  - @memberjunction/communication-types@4.3.0
  - @memberjunction/entity-communications-base@4.3.0
  - @memberjunction/communication-ms-graph@4.3.0
  - @memberjunction/communication-sendgrid@4.3.0
  - @memberjunction/content-autotagging@4.3.0
  - @memberjunction/doc-utils@4.3.0
  - @memberjunction/encryption@4.3.0
  - @memberjunction/core-entities-server@4.3.0
  - @memberjunction/data-context-server@4.3.0
  - @memberjunction/queue@4.3.0
  - @memberjunction/storage@4.3.0
  - @memberjunction/scheduling-actions@4.3.0
  - @memberjunction/scheduling-engine-base@4.3.0
  - @memberjunction/templates@4.3.0
  - @memberjunction/ai-provider-bundle@4.3.0

## 4.2.0

### Patch Changes

- Updated dependencies [d2938db]
  - @memberjunction/server@4.2.0
  - @memberjunction/ai-agent-manager@4.2.0
  - @memberjunction/ai-agents@4.2.0
  - @memberjunction/ai-engine-base@4.2.0
  - @memberjunction/ai-core-plus@4.2.0
  - @memberjunction/ai-provider-bundle@4.2.0
  - @memberjunction/ai-reranker@4.2.0
  - @memberjunction/actions-apollo@4.2.0
  - @memberjunction/actions-base@4.2.0
  - @memberjunction/actions-bizapps-accounting@4.2.0
  - @memberjunction/actions-bizapps-crm@4.2.0
  - @memberjunction/actions-bizapps-formbuilders@4.2.0
  - @memberjunction/actions-bizapps-lms@4.2.0
  - @memberjunction/actions-bizapps-social@4.2.0
  - @memberjunction/core-actions@4.2.0
  - @memberjunction/actions@4.2.0
  - @memberjunction/communication-types@4.2.0
  - @memberjunction/entity-communications-base@4.2.0
  - @memberjunction/communication-ms-graph@4.2.0
  - @memberjunction/communication-sendgrid@4.2.0
  - @memberjunction/content-autotagging@4.2.0
  - @memberjunction/doc-utils@4.2.0
  - @memberjunction/encryption@4.2.0
  - @memberjunction/core@4.2.0
  - @memberjunction/core-entities@4.2.0
  - @memberjunction/core-entities-server@4.2.0
  - @memberjunction/data-context-server@4.2.0
  - @memberjunction/queue@4.2.0
  - @memberjunction/storage@4.2.0
  - @memberjunction/scheduling-actions@4.2.0
  - @memberjunction/scheduling-engine-base@4.2.0
  - @memberjunction/scheduling-engine@4.2.0
  - @memberjunction/templates@4.2.0
  - @memberjunction/testing-engine@4.2.0

## 4.1.0

### Patch Changes

- 77839a9: Enable cascade deletes for AI Agent and Prompt entities, add cross-file dependency detection and --delete-db-only flag to MetadataSync for proper deletion ordering, fix CodeGen duplicate variable names for self-referential FKs, add requireConnectivity config to QueryGen, and add Gemini JSON parser support to DBAutoDoc.
- Updated dependencies [77839a9]
- Updated dependencies [9fab8ca]
- Updated dependencies [2ea241f]
- Updated dependencies [5af036f]
  - @memberjunction/core@4.1.0
  - @memberjunction/actions-bizapps-formbuilders@4.1.0
  - @memberjunction/core-entities-server@4.1.0
  - @memberjunction/core-actions@4.1.0
  - @memberjunction/data-context-server@4.1.0
  - @memberjunction/content-autotagging@4.1.0
  - @memberjunction/templates@4.1.0
  - @memberjunction/storage@4.1.0
  - @memberjunction/core-entities@4.1.0
  - @memberjunction/communication-ms-graph@4.1.0
  - @memberjunction/server@4.1.0
  - @memberjunction/scheduling-engine@4.1.0
  - @memberjunction/ai-agent-manager@4.1.0
  - @memberjunction/ai-agents@4.1.0
  - @memberjunction/ai-engine-base@4.1.0
  - @memberjunction/ai-core-plus@4.1.0
  - @memberjunction/ai-reranker@4.1.0
  - @memberjunction/actions-apollo@4.1.0
  - @memberjunction/actions-base@4.1.0
  - @memberjunction/actions-bizapps-accounting@4.1.0
  - @memberjunction/actions-bizapps-crm@4.1.0
  - @memberjunction/actions-bizapps-lms@4.1.0
  - @memberjunction/actions-bizapps-social@4.1.0
  - @memberjunction/actions@4.1.0
  - @memberjunction/communication-types@4.1.0
  - @memberjunction/entity-communications-base@4.1.0
  - @memberjunction/communication-sendgrid@4.1.0
  - @memberjunction/doc-utils@4.1.0
  - @memberjunction/encryption@4.1.0
  - @memberjunction/queue@4.1.0
  - @memberjunction/scheduling-actions@4.1.0
  - @memberjunction/scheduling-engine-base@4.1.0
  - @memberjunction/testing-engine@4.1.0
  - @memberjunction/ai-provider-bundle@4.1.0

## 4.0.0

### Major Changes

- 8366d44: we goin' to 4.0!
- fe73344: Angular 21/Node 24/ESM everywhere, and more
- 7aa23e7: 4.0
- 5f6306c: 4.0

### Minor Changes

- e06f81c: changed SO much!

### Patch Changes

- Updated dependencies [391393f]
- Updated dependencies [2f86270]
- Updated dependencies [65b4274]
- Updated dependencies [8366d44]
- Updated dependencies [f159146]
- Updated dependencies [58ec618]
- Updated dependencies [718b0ee]
- Updated dependencies [5c7f6ab]
- Updated dependencies [fe73344]
- Updated dependencies [7aa23e7]
- Updated dependencies [5f6306c]
- Updated dependencies [e06f81c]
  - @memberjunction/communication-ms-graph@4.0.0
  - @memberjunction/core-entities-server@4.0.0
  - @memberjunction/server@4.0.0
  - @memberjunction/ai-agent-manager@4.0.0
  - @memberjunction/ai-agents@4.0.0
  - @memberjunction/ai-engine-base@4.0.0
  - @memberjunction/ai-core-plus@4.0.0
  - @memberjunction/ai-provider-bundle@4.0.0
  - @memberjunction/ai-reranker@4.0.0
  - @memberjunction/actions-apollo@4.0.0
  - @memberjunction/actions-base@4.0.0
  - @memberjunction/actions-bizapps-accounting@4.0.0
  - @memberjunction/actions-bizapps-crm@4.0.0
  - @memberjunction/actions-bizapps-formbuilders@4.0.0
  - @memberjunction/actions-bizapps-lms@4.0.0
  - @memberjunction/actions-bizapps-social@4.0.0
  - @memberjunction/core-actions@4.0.0
  - @memberjunction/actions@4.0.0
  - @memberjunction/communication-types@4.0.0
  - @memberjunction/entity-communications-base@4.0.0
  - @memberjunction/communication-sendgrid@4.0.0
  - @memberjunction/content-autotagging@4.0.0
  - @memberjunction/doc-utils@4.0.0
  - @memberjunction/encryption@4.0.0
  - @memberjunction/core@4.0.0
  - @memberjunction/core-entities@4.0.0
  - @memberjunction/data-context-server@4.0.0
  - @memberjunction/queue@4.0.0
  - @memberjunction/storage@4.0.0
  - @memberjunction/scheduling-actions@4.0.0
  - @memberjunction/scheduling-engine-base@4.0.0
  - @memberjunction/scheduling-engine@4.0.0
  - @memberjunction/templates@4.0.0
  - @memberjunction/testing-engine@4.0.0

## 3.4.0

### Patch Changes

- 3a71e4e: Fix large text field corruptions, cross-platform improvements, more robust environment variable parsing for boolean values
- Updated dependencies [ef7acd8]
- Updated dependencies [3a71e4e]
- Updated dependencies [e552e5f]
- Updated dependencies [a3961d5]
  - @memberjunction/server@3.4.0
  - @memberjunction/core@3.4.0

## 3.3.0

### Patch Changes

- Updated dependencies [ad32a98]
- Updated dependencies [6ccd9d0]
- Updated dependencies [3f17579]
  - @memberjunction/server@3.3.0
  - @memberjunction/core@3.3.0

## 3.2.0

### Minor Changes

- 6806a6c: Add enterprise file storage accounts with credential-based authentication

### Patch Changes

- Updated dependencies [cbd2714]
- Updated dependencies [582ca0c]
  - @memberjunction/server@3.2.0
  - @memberjunction/core@3.2.0

## 3.1.1

### Patch Changes

- Updated dependencies [8c0b624]
  - @memberjunction/server@3.1.1
  - @memberjunction/core@3.1.1

## 3.0.0

### Major Changes

- f25f757: The foundation for MemberJunction v3.0's improved architecture, making it easier for developers to adopt and customize MJ for their needs.

### Patch Changes

- Updated dependencies [f25f757]
  - @memberjunction/server@3.0.0
  - @memberjunction/core@3.0.0
