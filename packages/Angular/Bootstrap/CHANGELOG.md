# @memberjunction/ng-bootstrap

## 6.3.0-edge.9

### Minor Changes

- 7b03e2c: Add per-channel agent policy rules, server-persisted capability envelopes (`AIAgentRun.CapabilityEnvelopeJSON`), durable channel rate/spend ledgers (`AIAgentChannelRateLedger`), clean-context isolation for untrusted channel wakes, and strict intersection enforcement across prompt construction, skill activation, sub-agent spawning, and action execution.
- 2c38356: Add 4-step Guided Agent Setup wizard, 5-step Turnkey Communications Setup screen, conversation-pinned CapabilityEnvelopeJSON enforcement across chat/resume/realtime sessions, scoped Agent Instance Setup actions, and caller-identity verification in BaseAgentManagementAction.
- d2c28ec: Add two complementary Explorer and Chat navigation primitives:
  1. **Pluggable Entity → App Record Opener Registry (`BaseEntityRecordOpener`)**: `NavigationService.OpenEntityRecord` now resolves priority-ordered `BaseEntityRecordOpener` subclasses (registered via `@RegisterClassEx`, with lazy chunk discovery and `{ ForceEntityForm: true }` opt-out for raw-table surfaces like Data Explorer) before falling back to the generic Entity Form. Ships built-in `InboxThreadRecordOpener` (`MJ: Inbox Threads`) and `InboxMessageRecordOpener` (`MJ: Inbox Messages`, minimal `ResultType: 'simple'`, `Fields: ['ThreadID']` lookup) so clicking Inbox citations opens Unified Inbox zoomed directly to `?thread=<id>`.
  2. **Direct `OpenApp` Navigation Chips in Chat**: Extends `@memberjunction/ai-core-plus` and `@memberjunction/ng-conversations` to parse, sanitize (rejecting prototype-pollution keys, unsafe schemes, control characters, and XSS), and render both `@{type:"app",...}` and `[[app:...]]` inline app-navigation chips, bubbling a Router-free `(OpenApp)` event up to Explorer Chat hosts wired to `NavigationService.SwitchToAppByNameOrID`, with matching guidance in the Loop agent system prompt and Inbox Management skill.

- d9f9681: Add MemberJunction core Record Digests primitive (`MJ: Record Digest Types`, `MJ: Record Digest Type Sources`, `MJ: Record Digest Epoches`, `MJ: Record Digest Documents`, `MJ: Record Digests`, `MJ: Record Digest Citations`, `MJ: Record Digest Requests`), distributed work-queue Record Processes (`MJ: Process Run Items`, `MJ: Process Schedule States`, RSP-1..RSP-4 fixes, hard run-level cost caps, deterministic evenly-spread & `LastDay` scheduling), dual-engine SQL Server & PostgreSQL migrations (`pg-migrate-v2`), `ArtifactGraphIndexer` managed-artifact no-index exclusion, `RecordDigest.*` Remote Operations, `Build Record Digest` Action, and L0/L1/L1R/L1A/L3A Record Digests UI surfaces across React Display Showcase and MJ Explorer.
- 024dae9: Retire the standalone `Record Digests` application and relocate its three surfaces to their native MJExplorer homes:
  - **Entity Record Forms**: Add unpinned-by-default `RecordDigestsToolbarAction` (`Key: 'digests'`, `Order: 68`), right-side slide-in drawer rendering the digest inside MJ's real MJ Doc Viewer (`<mj-markdown-artifact-viewer>`) with an **Open in MJ Docs** button, Citations & Source Provenance rail, immutable `vN-1 <-> vN` diff toggle, and live build cancellation, plus a strictly self-hiding wildcard `RecordDigestFormPanel` (`slot: 'after-fields'`).
  - **Knowledge Hub -> `Digests`**: Mount `RecordDigestStudioResource` immediately after `Feature Pipelines` with immutable-ID multi-type switching, Draft creation with required Reader Role selection, atomic `TransactionGroup` Revision CAS policy persistence, and a **View Batch Runs** cross-link.
  - **Admin -> `System & Dev` -> `Record Processes`**: Generalize `RecordProcessesQueueResource` across all 8 `RecordProcess.WorkType` workloads with per-process scoped run/schedule queries, `ProcessScheduleState` slot hydration, authoritative control transitions, and `?workType=` / `?processId=` deep links.
  - **Security & Library Isolation**: Enforce `BuildUser ∩ ReaderRole` entity and field-level security intersection in `RecordDigestEngine`, authorize form discovery via `RecordDigest.GetHistory`, ensure `System Only` Record Digest artifacts stay excluded from Library browse/shared feeds, and ship dual-engine SQL Server & PostgreSQL retirement migrations covering all incoming `Application` foreign keys plus `guides/RECORD_DIGESTS_GUIDE.md`.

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

- 08f9c75: Add MJ Diagrams Studio (`<mj-diagram-studio>`), scoped Diagram CRDT presence, pure leaf capability and preview/messaging adapters, opt-in agent authorization policies, Explorer layout worker bootstrap, review/import/card/diff panels, and registered `DiagramArtifactViewerPlugin` with Workflow fallback precedence.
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
- Updated dependencies [9479376]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [2109c11]
- Updated dependencies [a043941]
- Updated dependencies [ca5e5af]
- Updated dependencies [b744825]
- Updated dependencies [2fb1a39]
- Updated dependencies [e4faf5f]
- Updated dependencies [5db905b]
- Updated dependencies [7966021]
- Updated dependencies [68dde59]
- Updated dependencies [0b7f0f1]
- Updated dependencies [c416f75]
- Updated dependencies [222197a]
- Updated dependencies [49c0e2c]
- Updated dependencies [4213d60]
- Updated dependencies [79e78ad]
- Updated dependencies [bb702c3]
- Updated dependencies [5c4b582]
- Updated dependencies [f60591d]
- Updated dependencies [e2e3f20]
- Updated dependencies [7559c6b]
- Updated dependencies [f343fae]
- Updated dependencies [5aa05e8]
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
- Updated dependencies [b1ad22f]
- Updated dependencies [fdd066b]
- Updated dependencies [bf182b1]
- Updated dependencies [14c53f6]
- Updated dependencies [84c62db]
- Updated dependencies [c9e096d]
  - @memberjunction/communication-types@6.3.0-edge.9
  - @memberjunction/core-entities@6.3.0-edge.9
  - @memberjunction/ng-core-entity-forms@6.3.0-edge.9
  - @memberjunction/ai-core-plus@6.3.0-edge.9
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/ng-dashboards@6.3.0-edge.9
  - @memberjunction/ng-explorer-core@6.3.0-edge.9
  - @memberjunction/actions-base@6.3.0-edge.9
  - @memberjunction/ai-vectors-memory@6.3.0-edge.9
  - @memberjunction/graphql-dataprovider@6.3.0-edge.9
  - @memberjunction/ng-artifacts@6.3.0-edge.9
  - @memberjunction/ng-base-forms@6.3.0-edge.9
  - @memberjunction/ng-clustering@6.3.0-edge.9
  - @memberjunction/ng-dashboard-viewer@6.3.0-edge.9
  - @memberjunction/ng-entity-viewer@6.3.0-edge.9
  - @memberjunction/ai-engine-base@6.3.0-edge.9
  - @memberjunction/ng-conversations@6.3.0-edge.9
  - @memberjunction/ng-file-storage@6.3.0-edge.9
  - @memberjunction/ng-workflow-studio@6.3.0-edge.9
  - @memberjunction/feature-pipelines@6.3.0-edge.9
  - @memberjunction/rubrics-base@6.3.0-edge.9
  - @memberjunction/ng-shared@6.3.0-edge.9
  - @memberjunction/ng-auth-services@6.3.0-edge.9
  - @memberjunction/ng-shared-generic@6.3.0-edge.9
  - @memberjunction/entity-communications-base@6.3.0-edge.9
  - @memberjunction/tag-engine-base@6.3.0-edge.9
  - @memberjunction/ng-explorer-settings@6.3.0-edge.9
  - @memberjunction/ng-connected-accounts@6.3.0-edge.9
  - @memberjunction/ng-entity-action-ux@6.3.0-edge.9
  - @memberjunction/ng-mj-livekit-room@6.3.0-edge.9
  - @memberjunction/ng-tours@6.3.0-edge.9
  - @memberjunction/tours-runtime@6.3.0-edge.9
  - @memberjunction/ai-realtime-client@6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- d0ba4d4: Add a shared Workflow Studio for Chat artifacts and the Workflows app. Edit a versioned draft with Agent Manager, test steps with sample data or budgeted AI calls, and review changes before publishing. The agent form shows the published workflow and opens the same draft for edits.

  Add the Workflow artifact type, an instantiable Flow template, unique draft linkage, protected publication receipts and transactional publication with permission and drift checks. Rebase drafts onto live changes with explicit conflict resolution, reconcile concurrent edits and limit AI preview spending. Preserve workflow settings during conversion, improve Agent Manager diagnostics and connected account guidance, and publish its evaluation rubric and seven scenarios.

  Allow workflow editors to repair unavailable bindings and publish scheduled and on-demand workflows. Mark record-change triggers as preview only and block their publication until events can run as the workflow owner. Restrict event writes to the caller’s permissions and accept only validated change predicates. Keep cloned prompts shared, skip duplicate workflow versions when only key order changes, and block template extensions during preview pricing and execution.

  Upgrade the Workflows app with a resizable/collapsible Folders and `MJ: AI Agent Categories` sidebar (moving starter workflows into Create Workflow), inline Workflow/Trigger/Date/Status filters on the Runs tab with authentic server-provenance trigger badges, obstacle-avoiding Visio-style orthogonal connectors (`Orthogonal` / `Curved` toolbar toggle, default `Orthogonal`) with label-aware auto-spacing, a resizable right-docked in-memory `Test Run` panel with a compact disclosure pill, and a Clean Flow View default for embedded Workflow Artifacts in MJ Chat — persisting all layout, filter, and viewing preferences per user via `UserInfoEngine`.

- 29a9a26: Introduce the Universal Binding Request Card (`L0 → L1 → L1R → L2 → L3`) and Pluggable Actionable Commands architecture (`@RegisterClass` server sanitizers/headless handlers + UI card renderers) with the Loop Agent `request:binding` wire protocol (`enableBindingRequests` opt-in gate, default OFF, enabled on Chief of Staff / derived personal agents like Pepper and Sage, plus deterministic tool-error upgrade and GraphQL headless exposure).
- 71c6988: Add Editable Custom ERDs (Feature A) and Live Data-Bound Entity & Org-Chart Diagrams (Feature B) on v2 Library Diagrams (`application/vnd.mj.diagram+json`, zero new DB tables):
  - Pure-L0 `@memberjunction/diagram-core` ERD capture, zero-movement `ComputeIncrementalErdLayout`, `DiffErdSchemaDrift`, undoable `ApplyErdSchemaRefreshToDocument`, two-layer `ReconcileLiveDataBinding`, shared `BuildProjectedLiveDiagramDocument`, crow's-foot edge markers, PNG export, and dedicated frozen-scene renderer.
  - React 19 (`@memberjunction/diagram-react`) L1R/L2R parity (`<MJDiagramStudio />`, `<SchemaEntityPicker />`, `<SchemaDriftBanner />`, `<LiveRecordPreviewCard />`, `<LiveBindingPicker />`, `useLiveDiagramBindings`, `useErdSchemaDrift`).
  - Angular L2A–L4A (`@memberjunction/ng-diagram-studio`, `@memberjunction/ng-artifacts` `DiagramArtifactViewerPlugin`, `@memberjunction/ng-entity-relationship-diagram` `Save as Editable Diagram`, wired across Entity Admin, Database Designer, and Entity Form ERD).
  - Strict viewer-scoped RLS + FLS + anti-oracle server resolver (`DiagramLiveDataService` & GraphQL `ResolveDiagramLiveBinding` / `ResolveDiagramErdMetadata`), Yjs CRDT live-row smuggling guards, HMAC-signed frozen snapshot redaction in `DocumentLiveBlockEngine`, canonical `Diagram` artifact type metadata, dual-platform SQL/PG integration tests, and core guides powered by ICF (`more-cheese`) examples.
- 66dc9a0: Add Entity-Bound Record Dashboards (`BoundEntityName` with single and composite `CompositeKey` PK binding, top-level Dashboards gallery and Home filtering with a dedicated "Record dashboards" filter, generic Entity Record Picker when opened directly, and `?recordKey=` query-param round-trip), Grid Row Expansion `kind: 'dashboard'` via a zero-circular-dependency Angular DI/ClassFactory bridge with direct PK and outbound FK discovery and cycle protection, and three shipped MJ Core entity-bound mini-dashboards (`AI Agent 360`, `Entity Architecture 360`, and `User Activity 360`).
- 5b4b46c: Implement MJ Inbox Front Door (Phase 1 & Phase 2):
  - **Phase 1 (Deterministic Front Door & `MJ: User Views`):** Metadata-driven `ExtendedType = Email` sender matching (`DeterministicT0Resolver`, zero `bizapps-common` coupling), `$0` deterministic `<150ms` sender fact strip, docked `MJRecordPreviewCardController` cards, explicit cross-system discrepancy badges, inline sender disambiguation (`State = Confirmed` persistence), and `MJ: User Views`-backed Inbox views (`Inbox`, `Needs Reply`, `Starred`, `Snoozed`, `Archive`, `Sent`, plus custom Filter Builder / Smart Filters under Advanced).
  - **Phase 2 (User-Scoped Personal Graph, Pre-Filtered Semantic Search & Revocation):** Strict User RLS SQL Server & PostgreSQL migrations (`V202612280600`, `V202612280605`), outbound-only edge invariant, derived `InboxEntityLinkEdgeProvider`, composable `Personal Context Graph` skill + actions (`Query Personal Graph`, `Record Personal Context`, `Traverse User Context`), unbypassable entity-layer `AgentExecutionContext` binding guard on `MJGraphEntityServer` & `MJGraphEdgeEntityServer`, mandatory native pre-filtered zero-prose semantic search with non-`Off` PII redaction & self-contained durable vector deletion, `SpaceGrantRevoked` end-to-end cache/vector/graph/DOM revocation wiring, and the permanent live dual-DB (PostgreSQL & SQL Server) Permission-Revocation Killer integration check.
- c31fdd7: Update Inbox app, resource, and workspace brand/onboarding icons to `fa-solid fa-envelope`, compact the Explorer shell top-nav search bar and action gaps below 1400px so `mj-app-nav` does not prematurely overflow at 1280×720, sync `prompt-categories` before `prompts` in regression DB setup so Inbox prompt category lookups resolve on fresh databases, and resolve pre-existing CI baseline hygiene issues (Turbo remote-cache PR gating in `browser-extension-ci.yml`, stale Angular/Server class-registration manifests, `__mj.ts` GraphQL schema import order, spec anti-pattern casts in `browser-extension-host`, and `check:standards` compliance).
- 5ff32e5: Introduce the unified **MJ Media** artifact pillar (`JSON → Media → { Image Production, Video Production, Audio Production }`) and generic `MJ: Artifact Renditions` schema across SQL Server, PostgreSQL, core/AI engines, agent tools, and Angular Explorer UI:
  - **Schema, Migrations & Security**: Add `MJ: Artifact Renditions` (`__mj.ArtifactRendition`) with deterministic SQL Server and PostgreSQL migrations, direct `FileID` FK to `MJ: Files` (zero base64 in SQL), unique `(SourceArtifactVersionID, RecipeKey, InputDigest)`, `MJ: File Entity Record Links` sidecars, dual-platform RLS coverage (`UI: Accessible Artifact Renditions` & `UI: Accessible Files`), `Conversation.AnchorType` support for `ImageRegion` and `TimelineRange`, and fail-closed Restricted-Data Entitlement Guards across entity servers and `MediaStreamHandler` (16 MiB chunk cap + 60s entitlement re-check).
  - **Unified Media Core, Yjs CRDT & Brand Kit Policy**: Add `MediaProjectSpec` (Image, Video, Audio), fractional lexicographic `OrderKey` ordering, unified `ComputeMediaMasterTimeline` (`ImportedTiming` resolution), strict 512 KiB / zero-base64 / zero-HTML Yjs CRDT codec and native `ArtifactCollaborationServer` rooms, `TimelineRange`/`ImageRegion` anchored `@Agent` comments & Suggesting View normalization, 0/1/N/pinned Brand Kit policy with WCAG AA fallback, and lossless bidirectional `VideoGenerationSpec` 1.0 compatibility adapters.
  - **Engines, Frontier Agents & Tools**: Add per-beat slotted `MJVideo.OnFrame(t)` hydration + zero-LLM typed slot editing, deterministic fast-path `CompileScene` templates, SHA-256 narration stem caching, standalone FFmpeg `AudioBriefingRenderer` (zero Chromium, 900s cap), `ImageProductionEngine` wrapping `AIImageGenerationRunner` with direct `MJ: Files` & `MJ: Artifact Renditions` storage, `MediaToolLibrary` (`@RegisterClass`), `ArtifactSynthesisEngine` `image | video | audio` synthesis targets, realtime `ArtifactWorkspaceChannelServer` Media support, and declarative `Media Producer` AI skill metadata.
  - **Media Studio UI, Docs Suite Interop & Tests**: Add L2 `<mj-media-studio>` & `MediaStudioViewerPlugin` (Image/Video/Audio studios, multi-variant gallery/compare, Brand Kit picker, region/timeline `@Agent` comments, Suggesting View banner, governed 1-click Publish modal), converge Video Studio Explorer dashboard onto `<mj-media-studio>`, add Library preview cards & creation starters, wire playable inline Media embeds in MJ Docs & MJ Slides, extend `ArtifactNavigationAnchor`, add `IT260` Media Artifact Suite integration test bundle, and refresh all server and Angular bootstrap class-registration manifests.

- cd5a96a: Add the platform-wide `MJ: Redaction Modes` plugin architecture, `@memberjunction/pii-protection-mj` bridge package, four first-class PII Core Actions (`Detect PII`, `Redact Text`, `Rehydrate Redacted Text`, `Scrub Structured Data`) with declarative actions/skill/prompt metadata, automated Knowledge Hub Feature Pipeline PII scrubbing (spec, engine, and visual builder + config UI), `ContentPipeline` `ScrubPIIStage`, and `.mjdiag` Diagnostics Stage-2 PII scrubbing.
- 0f43caf: Consolidate Testing Workbench navigation into a single-level Explorer App Nav (`Overview`, `Explorer`, `Runs`, `Benchmarks`, `Analytics`, `Review & Judges`, `Canaries`), generalize MJ Bench into a metadata-driven `Benchmarks` workspace auto-loaded via `Testing.GetBenchmarkLeaderboard` with suite-scoped Pareto and Matrix views, move Harbor import/export into Explorer and Suite Form menus, feature-gate unconfigured Eval Architect chrome, wire `EvaluationPreferencesService` in Runs and Test Suite Runs, guard `PromptEvalDriver` persisted `TargetLogID`, purge superseded dogfood benchmark metadata, and polish Testing/Rubric forms and documentation.

  Notable type updates:
  - `TestRunSummary.score` is now `number | null` so in-progress (`Running`) runs are not coerced to `0`.
  - Aligned exported helper property casing in `@memberjunction/testing-cli` `mj-bench.ts` (`BuildTargetScoresResult.TargetScores`, `BenchmarkTargetMatch.Target` / `Source`) to MJ PascalCase conventions.

- 05c4a9f: Introduce the Unified Inbox v3 Core Primitive schema (11 new tables + additive outbox claim/send-auth migration `V202612250200` with paired SQL Server and PostgreSQL migrations), generated entities and RO-3 operation bases, multi-`To` delivery support on communication providers (`@memberjunction/communication-types`, `MSGraphProvider`, `LocalJsonCommunicationProvider`), disk-backed multi-source JSON fixtures across Email, Calendar, Slack, and Teams with in-memory overlay vs. atomic disk write-back modes and Loom continuous-append helpers (`AppendLocalJsonItems`, `.chunks/*.json`, `.append.ndjson`) in `@memberjunction/communication-engine`, `@memberjunction/inbox-server` (4 plugin registries, multi-source `LocalJsonMultiSourceInboxProvider` with per-source capabilities and bidirectional `ApplyAction` write-back, 3-tier monotonic governance engine, Compose/Reply/Forward, `AudienceHash` TOCTOU guardrail, Server Undo Outbox with atomic DB claim & MJServer startup dispatcher, content-bound single-use approvals, deterministic rules, T0 HMAC `TextQuoteAnchor` linking with keyset pagination & live RLS/FLS checks, `PrivateLink` vs. CRLF-safe redacted `SharedSnapshot` promotions, swappable fast AI triage & draft services, 24 RO-3 operations including `Inbox.PreviewAudience`, `Inbox.SetStarred`, `Inbox.SendDraft`, and `Inbox.ListSnapshotsForRecord`, and 7 governance-enforced Actions), strict textbook `L0 -> L5` `Inbox` UI stack (`@memberjunction/inbox-core` L0 headless engines & semantic `--mj-*` CSS + L1 Vanilla DOM controllers, `@memberjunction/inbox-react` L1R React 19 wrappers + live `Inbox` tab in `@memberjunction/react-display-showcase`, `@memberjunction/ng-inbox` L1A Angular wrappers mounting the exact same L1 DOM controllers, `@memberjunction/ng-inbox-workspace` L3A RO-3 connected workspace & `<mj-inbox-record-timeline>`, and `InboxDashboardResourceComponent` L4A Explorer app with default-install persistent top-right icon via `metadata/applications/.inbox-application.json`), dedicated Unified Inbox v3 Integration Test World & deterministic live-DB integration suite, declarative metadata (channel types with local fixture seeded inactive, entity resolvers, promotion sinks, categories, default org governance policy, prompts, polymorphic FK, RLS filters, permissions, `Inbox Management` AI skill), and skill-only attachment to `Chief of Staff`.

### Patch Changes

- d7b364c: Upgrade AI Agent Run skill observability and add a custom left-nav `MJ: AI Skills` form:
  - Fix timeline skill pill spacing, make pills clickable to open `MJ: AI Skills` without selecting the step row, and attach a cached rich Skill Hovercard (`AISkillRecordPreviewPopoverComponent`) displaying Activation Mode, Category/Status, Description snippet, Linked Actions & Bound Agents counts, and a leftmost primary "Open Skill →" action.
  - Upgrade the AI Agent Run step inspector Skills tab with the same Skill Hovercard + "Open Skill" navigation link, fix horizontal right-edge clipping in the Provenance of Authority card, and prevent raw JSON from rendering beneath the Skills/Workflow tabs.
  - Introduce a modern left-nav `MJ: AI Skills` form (`MJAISkillFormComponentExtended`, `AISkillFormPolicy`, `AISkillOverviewPanel`, `AISkillInstructionsPanel`, `AISkillActionsPanel`, `AISkillAgentsPanel`) with inline edit support, KPI stat chips, quick-jump action/agent links, and full MJ Forms Architecture integration.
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

- fd45e9d: Upgrade the Queries workspace and `MJ: Queries` entity form with a schema-driven 13-modality Display Property Sheet (`<mj-display-config-prop-sheet>`), a 2-tab resizable `Display & Drill-Downs` slide-over drawer and resizable `Edit Query` drawer with `UserInfoEngine` width persistence, strict entity/RLS/approval permission gating, one-click `Open Record` navigation, left-rail Query Favorites via `MJ: User Favorites`, and a modernized left-nav `MJ: Queries` entity form with modular `BaseFormPanel` hero, Live Preview & Display Studio, and SQL & Composition Studio contributions.
- 926bf36: Refactor `<mj-query-viewer>` and `<mj-entity-viewer>` as L3A source-bound wrappers over `<mj-data-viewer>` with `SavedQueryDataSource` and `EntityViewDataSource`, persisting canonical `IDisplayConfiguration` to `DisplayState` and `ViewTypeID` (leaving `MJ: Queries.Configuration` untouched), and wire multi-provider-safe `Provider` and `ViewTypeID` threading across Query Browser, `SingleQueryComponent`, `QueryResource`, Chat `DataArtifactViewer`, and Dashboard parts.
- d3afc3d: S16 UX L0–L5 final QA polish, accessibility fixes, and regression test coverage:
  - **`@memberjunction/display-react`:** Rendered viewport-derived `GanttChart` time-axis header ticks (keeping month+day labels for short Fit All ranges via `includeYear = stepDays >= 60` so labels remain unique), added `role="row"`/`role="gridcell"` semantics in `CalendarDisplay` and `GanttChart`, suppressed Cartesian axis rails on pie/donut `ChartDisplay`, improved WCAG 2.1 AA semantics/truncation across display widgets, and added corresponding unit tests.
  - **`@memberjunction/display-core`:** Updated semantic contrast tokens in `display-tokens.css`.
  - **`@memberjunction/ng-gantt`:** Widened default grid/owner columns, added label halos, moved the `TODAY` indicator behind bars/labels, and improved treegrid semantics and contrast.
  - **`@memberjunction/ng-entity-viewer` & `@memberjunction/ng-query-viewer`:** Hardened async reload/save guards, error handling, SQL escaping, and added DOM regression tests (`F-8a`–`F-8e`).
  - **`@memberjunction/ng-bootstrap`, `@memberjunction/ng-bootstrap-lite`, `@memberjunction/server-bootstrap`:** Updated generated `mj-class-registrations.ts` manifests.

- 7d98275: Migrate all 102 legacy `mjUILayer` declarations (`runtime`, `widgets`, `surface`, `shell`) to the canonical `L0`–`L5` framework-suffix taxonomy (`L0`, `L1`, `L1A`, `L1R`, `L1RN`, `L2`, `L2A`, `L3`, `L3A`, `L4A`, `L5A`, `L5R`) based on an explicit dependency and source-import audit (`scripts/audit-ui-layers.mjs` + `plans/archive/UI_LAYER_MIGRATION_TABLE.md`). Adds per-subpath `mjUILayerExports` to `@memberjunction/ui-primitives-core` and updates `UI_LAYERING_GUIDE.md`, `CLAUDE.md`, `AGENTS.md`, and Angular nested guides.
- 617a495: Upgrade Grid Master-Detail row expansion to support 4-channel inbound FK discovery (1:N regardless of `DisplayInForm`, multi-FK OR groups, M:N `joinView` subqueries, and polymorphic `EntityIDFieldName` links), any accessible saved `MJ: User View` across all 13 built-in display modalities (plus `inherit`), and any registered Form Contribution (`BaseFormPanel` or metadata `MJ: Entity Form Contributions`) via a decoupled `BaseFormDetailContributionDriver` with frameless `EmbeddedInDetailRow` rendering and zero circular dependencies.
- Updated dependencies [d0ba4d4]
- Updated dependencies [d7b364c]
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
- Updated dependencies [49c01cc]
- Updated dependencies [3360bec]
- Updated dependencies [78100ae]
- Updated dependencies [799945f]
- Updated dependencies [37c534b]
- Updated dependencies [061d8d4]
- Updated dependencies [62090a8]
- Updated dependencies [7ac5bb1]
- Updated dependencies [2ede1b6]
- Updated dependencies
- Updated dependencies [e1a17be]
- Updated dependencies [2d639a2]
- Updated dependencies [0eed551]
- Updated dependencies [71c6988]
- Updated dependencies [66dc9a0]
- Updated dependencies [9ba09c1]
- Updated dependencies [7b4afd3]
- Updated dependencies [aedaa65]
- Updated dependencies [f32b2cd]
- Updated dependencies [fa1e499]
- Updated dependencies [ff16ff8]
- Updated dependencies [a62e908]
- Updated dependencies [e1a822c]
- Updated dependencies [23f4e2e]
- Updated dependencies [387a9f7]
- Updated dependencies [f32ebe9]
- Updated dependencies [f185101]
- Updated dependencies [c80bb55]
- Updated dependencies [e46f23a]
- Updated dependencies [f6f497a]
- Updated dependencies [6588fbe]
- Updated dependencies [c83d105]
- Updated dependencies [e4be30e]
- Updated dependencies [61532b0]
- Updated dependencies [bdff0b8]
- Updated dependencies [53de261]
- Updated dependencies [133cb5f]
- Updated dependencies [06ac398]
- Updated dependencies [20727ed]
- Updated dependencies [e8b98e6]
- Updated dependencies [2da739a]
- Updated dependencies [93dde1b]
- Updated dependencies [4af179c]
- Updated dependencies [ee257db]
- Updated dependencies [0e177fd]
- Updated dependencies [acba28a]
- Updated dependencies [eb48f51]
- Updated dependencies [5b4b46c]
- Updated dependencies [3a6128e]
- Updated dependencies [5ac2250]
- Updated dependencies [c31fdd7]
- Updated dependencies [85a5a81]
- Updated dependencies [424f1c8]
- Updated dependencies [c14f0dd]
- Updated dependencies [563ea6b]
- Updated dependencies [302ac42]
- Updated dependencies [45b5871]
- Updated dependencies [7f52fcb]
- Updated dependencies [09aa2ec]
- Updated dependencies [f226e57]
- Updated dependencies [75fc4f7]
- Updated dependencies [07f701b]
- Updated dependencies [e7e0848]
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
- Updated dependencies [cab949c]
- Updated dependencies [cc3d62a]
- Updated dependencies [a0a744f]
- Updated dependencies [66701e9]
- Updated dependencies [b968fbe]
- Updated dependencies [43a2a7c]
- Updated dependencies [fd45e9d]
- Updated dependencies [64b76a9]
- Updated dependencies [77e8490]
- Updated dependencies [e0e6006]
- Updated dependencies [51f2df9]
- Updated dependencies [5460078]
- Updated dependencies [0ceb39d]
- Updated dependencies [0aa0fa3]
- Updated dependencies [5695bf3]
- Updated dependencies [0f43caf]
- Updated dependencies [7c557f6]
- Updated dependencies [2f74bd6]
- Updated dependencies [a7c4ce5]
- Updated dependencies [9400d64]
- Updated dependencies [d1000a6]
- Updated dependencies [9592353]
- Updated dependencies [9852ac9]
- Updated dependencies [d90d40f]
- Updated dependencies [c0e888f]
- Updated dependencies [34ef0f0]
- Updated dependencies [8e603d2]
- Updated dependencies [03c171c]
- Updated dependencies [9b5b044]
- Updated dependencies [05c4a9f]
- Updated dependencies [a9aeb09]
- Updated dependencies [52f4165]
- Updated dependencies [41dd067]
- Updated dependencies [907d321]
- Updated dependencies [e0b6b7c]
- Updated dependencies [926bf36]
- Updated dependencies [86708c2]
- Updated dependencies [d3afc3d]
- Updated dependencies [6677273]
- Updated dependencies [7d98275]
- Updated dependencies [6af2e3c]
- Updated dependencies [617a495]
- Updated dependencies [e041051]
- Updated dependencies [311ef47]
- Updated dependencies [22a2db3]
- Updated dependencies [12b5ca7]
  - @memberjunction/ai-core-plus@6.3.0-edge.8
  - @memberjunction/core@6.3.0-edge.8
  - @memberjunction/core-entities@6.3.0-edge.8
  - @memberjunction/ng-artifacts@6.3.0-edge.8
  - @memberjunction/ng-core-entity-forms@6.3.0-edge.8
  - @memberjunction/ng-dashboards@6.3.0-edge.8
  - @memberjunction/ng-workflow-studio@6.3.0-edge.8
  - @memberjunction/ng-base-forms@6.3.0-edge.8
  - @memberjunction/ng-entity-viewer@6.3.0-edge.8
  - @memberjunction/ng-connected-accounts@6.3.0-edge.8
  - @memberjunction/ng-conversations@6.3.0-edge.8
  - @memberjunction/ai-realtime-client@6.3.0-edge.8
  - @memberjunction/ng-auth-services@6.3.0-edge.8
  - @memberjunction/ng-explorer-core@6.3.0-edge.8
  - @memberjunction/feature-pipelines@6.3.0-edge.8
  - @memberjunction/ng-shared@6.3.0-edge.8
  - @memberjunction/ng-dashboard-viewer@6.3.0-edge.8
  - @memberjunction/ai-vectors-memory@6.3.0-edge.8
  - @memberjunction/communication-types@6.3.0-edge.8
  - @memberjunction/graphql-dataprovider@6.3.0-edge.8
  - @memberjunction/ai-engine-base@6.3.0-edge.8
  - @memberjunction/tours-runtime@6.3.0-edge.8
  - @memberjunction/ng-explorer-settings@6.3.0-edge.8
  - @memberjunction/actions-base@6.3.0-edge.8
  - @memberjunction/ng-file-storage@6.3.0-edge.8
  - @memberjunction/ng-clustering@6.3.0-edge.8
  - @memberjunction/ng-shared-generic@6.3.0-edge.8
  - @memberjunction/rubrics-base@6.3.0-edge.8
  - @memberjunction/ng-entity-action-ux@6.3.0-edge.8
  - @memberjunction/ng-mj-livekit-room@6.3.0-edge.8
  - @memberjunction/ng-tours@6.3.0-edge.8
  - @memberjunction/tag-engine-base@6.3.0-edge.8
  - @memberjunction/entity-communications-base@6.3.0-edge.8

## 6.3.0-edge.7

### Minor Changes

- ab2d896: Add unified OS notification L0 contract (`IOSNotificationHostAdapter`), `MJ: User Push Devices` schema and `Push` notification channel columns (SQL Server + PostgreSQL parity), and `NotificationEngine` push/desktopOS dispatch:
  - **`@memberjunction/interactive-component-types`**: Publish framework-free L0 `IOSNotificationHostAdapter` contract (`GetPermissionState`, `RequestPermission`, `Show`, `Dismiss`, `SetBadgeCount`, `OnClick`), payload/deep-link/action types, badge normalization, and runtime type guards.
  - **Schema & Metadata (SQL Server + PostgreSQL parity)**: Add `MJ: User Push Devices` entity (`UserID`, `Platform`, `Provider`, `DeviceToken`, `SubscriptionData`, `InstallationID`, `DeviceName`, `AppSlug`, `IsActive`, `LastSeenAt`, `LastError`, `LastErrorAt`), `UserNotificationType.DefaultPush`, `UserNotificationPreference.PushEnabled`, and `ScopedNotificationConfig.Push` (with `pg-migrate-v2` baked CodeGen PG counterpart). Seed declarative metadata for `Push` base message type, `Expo Push` communication provider, self-only RLS permissions and `AllowCaching: false` / `NotCloneable` protection on `MJ: User Push Devices`, and generated ORM/GraphQL/Angular form artifacts.
  - **`@memberjunction/notifications` & `@memberjunction/communication-expo-push` & `@memberjunction/server`**: Extend `NotificationEngine` and `ScopedNotificationConfigResolver` with the `push` channel and a `desktopOS` dispatcher hook; load active `MJ: User Push Devices` scoped to the recipient (with graceful fallback to legacy `MJ: User Settings` `mobile.pushDeviceToken`), dispatch via `Expo Push`, and automatically deactivate devices (`IsActive = false`) and record `LastError` on `DeviceNotRegistered` receipts.

- 44f9588: Add Contract 1 (`B/S-1`) up-front additive schema and `JSONType` sweep for Unified MJ Testing, Replay, Live AI Canaries, and Harbor Interoperability:
  - Add `SplitTestRunObservation` and `SplitTestRunScore` tables with `ServerOperationOnly` write authority, fenced `ClaimToken`/`ClaimedAt` lease columns, `CHECK (IsPrimarySubjectObservation = 0 OR ExposedAt IS NOT NULL)`, filtered unique and composite query indexes, and dual-dialect RLS filters bound via `MJ: Entity Permissions`.
  - Add nullable `EvaluatedDenominator` to `SplitTestSnapshot` and nullable `Configuration` columns to `SplitTestSnapshot`, `SplitTestAssignment`, `TestRun`, `TestRunFeedback`, and `TestRunOutput`, with a matching `pg-migrate-v2` PostgreSQL migration (`migrations-pg/v6/`).
  - Extend existing `JSONType` definitions (`ITestConfiguration`, `ISplitTestConfiguration`, `ISplitTestVariantConfiguration`, `ISplitTestGoalConfiguration`) and add the 10 new `JSONType` definitions covering all 14 evaluation and canary entities.
  - Add a minimal read-only Run Observations grid section to the custom `MJ: Split Tests` Explorer form.

- bdedecb: Add the Guided Tours framework primitive (Phases 0–3) and extract `@memberjunction/graph` as a standalone zero-dependency graph engine.
  - **`@memberjunction/graph`**: Extract generic DAG/state-machine traversal (`IGraphRepository`, `FindEligibleNodes`, `EvaluateOutgoingEdges`, `IsJoinSatisfied`, `DetectCycle`), topological/reachability/dominator algorithms, and pure Sugiyama layered layout (`LayoutGraphNodes`, `RankGraphNodes`, `GraphLayoutBounds`) from `@memberjunction/ai-core-plus` into a standalone L0 package shared by Flow agents, TaskGraph, and Guided Tours.
  - **Guided Tours schema, JSONTypes & Remote Operations**: Add the 14-table Guided Tours schema (`Tour`, `TourVersion`, `TourStep`, `TourStepPath`, `TourStepType`, `TourTrigger`, `TourPrerequisite`, `TourSurface`, `TourSurfaceTour`, `LearningPath`, `LearningPathTour`, `TourRun`, `TourRunStep`, `TourOverride`), strongly typed `Configuration` / `Anchor` / `Completion` / `Goal` / `Prepare` / `LaunchPolicy` / `Definition` `JSONType` interfaces, and 5 `Tours.*` Remote Operations (`RecordEvents`, `EvaluatePredicates`, `GetSurfaceTours`, `ClaimGuestRuns`, `PublishTour`).
  - **`@memberjunction/tours-runtime` & `TourEngine`**: Add the pure TypeScript `TourSession` runtime with pluggable step logic (`Spotlight`, `Action`, `Modal`, `Banner`, `Beacon`, `Choice`, `Media`, `AskAgent`, `EmbeddedComponent`), 13 anchor strategies, 10 completion checks, 7 smart triggers, eligibility & interruption-budget chain, `Visual` / `Verify` / `Recorder` directors, `TourAgentToolkit`, and `TourEngine` client metadata/progress cache with optimistic run overlays.
  - **`@memberjunction/ng-tours` & `<mj-tour-host>` web element**: Add Light DOM tour overlays isolated via `@layer mj-tours-defaults` + `mjt-` classes + `--mj-z-tour-*` tokens, SVG `evenodd` spotlight cutout, `SiblingInertManager` / `TourFocusManager` (including `ArrowLeft`/`ArrowRight` navigation), runtime `ComponentSpec` interactive steps (`<mj-react-component>`), and a two-stage standalone `<mj-tour-host>` custom element (`mj-tours.js` shell + lazy `mj-tours-session.js` + split step chunks).
  - **`@memberjunction/tours-server` & shared embed sessions**: Add `MJTourEntityServer` / `MJTourStepEntityServer` / `MJTourVersionEntityServer` immutability & canonical SHA-256 snapshotting, server predicates, Remote Operations (with automatic initial v1 snapshotting on first run and `UI`-role ownership enforcement), Actions, `TourSurface` (`ts_*`) guest session support in `WidgetSessionService` with RV4 guest-to-user claim and RV5 erasure, 36 core shipped tours (155 steps), 2 interactive `ComponentSpec` tour widgets, 11 learning paths, and deterministic server integration bundle `IT244` (`guided-tours`).
  - **MJ Explorer, Tour Studio, Embedded Sage (`Chrome="bar"`) & `tour-anchors` check**: Integrate `ExplorerTourHost`, shell User Menu Tours & Learning Paths launcher, Omnibar tour search & `"how do I"` signal, 4-tab `TourStudioDashboard`, compact `Chrome="bar"` mode on `<mj-realtime-session-overlay>` & `<mj-realtime-widget>` gated behind `Tours.SageVoiceGuide.Enabled` (default `false`), headless `TourChannel` driving verbs (`highlight`, `selectChoice`, `advanceStep`, `goBack`, `demonstrateStep`) with a 3-tier safety gate, `FormAnchorNavigator`, and the `tour-anchors` static standards check.

### Patch Changes

- a9792ef: Redesign the MemberJunction Admin application into four authorization-gated tabs (`Overview`, `Analytics & Audit`, `Identity & Access`, `System & Dev`), move ERD into Data Explorer, add `AuthorizationName` nav-item gating, add accordion support to `<mj-left-nav>`, add the `inline` variant to `<mj-page-header>`, and add fluid wide layouts, responsive mobile support, a resizable slide-in user drawer, deep linking, and `UserInfoEngine` preference persistence.

  **Upgrade note:** Built-in `Developer` and `Integration` roles are granted `Admin: Access` and `Data Explorer: ERD` automatically. Custom roles that have access to the Admin application (or need the ERD tab in Data Explorer) will see no Admin tabs until they are granted `Admin: Access` (or one of the granular `Admin: Overview`, `Admin: Analytics`, `Admin: Identity & Access`, `Admin: System & Dev` authorizations). Additionally, the `SystemHealthWidget` dashboard widget (available on Home and custom dashboards) now requires `Admin: Overview` or `Admin: System & Dev` authorization; users without either will see a permission message in place of telemetry metrics.

- add8582: Regenerate Angular class-registration and lazy-feature manifests to include `AdminEgressGovernanceResourceComponent` added in #8025.
- Modernize the Integrations application into a 4-tab layout (`Overview`, `Integrations`, `Activity`, `Schedules`) built on the composable Card Grid dashboard architecture, consolidate Activity and Connector Analytics into one **Activity & Telemetry** workspace, improve error visibility, and expose additional integration framework operations in `GraphQLIntegrationClient`:
  - **`@memberjunction/graphql-dataprovider`**: Expand `GraphQLIntegrationClient` with `ProbeCredentials`, `ReactivateConnection`, `EnqueueSync`, `ListSchedules`, `ListCustomColumnCandidates`, `PromoteCustomColumns`, `GetSyncConfig`, `SetSyncConfig`, `GetConnectorSettingsSchema`, `GenerateAction`, `StartSchemaRefresh`, `SchemaEvolution`, `ListRuns`, and `TailRunEvents`, and extend `DeactivateConnection`, `StartSync`, `CreateSchedule`, and `GetSyncHistory`.
  - **`@memberjunction/ng-integration-analytics`**: Guard `ParseConnectorRunAnalytics`, `HTTPStatusCounts`, and `BuildConnectorDriftRows` against partial `AnalyticsJSON` payloads, normalize shorthand `P50Ms`/`P95Ms` latency fields, prevent `null ms` rendering, and add an optional `[ShowHeader]` input on `<mj-connector-run-detail>`.
  - **`@memberjunction/ng-dashboards` (`Integration`)**:
    - Replace the hardcoded Overview view with `<mj-dashboard-editor>` in `card-grid` mode backed by `Integrations Overview` dashboard metadata, a 5-card live KPI header strip, a shared `IntegrationOverviewDataService`, and 8 standalone compiled `BaseDashboardPart` widgets (`IntegrationKpiSummaryWidget`, `IntegrationHealthGridWidget`, `IntegrationRecentActivityWidget`, `IntegrationSyncVolumeWidget`, `IntegrationScheduleTimelineWidget`, `IntegrationDriftAlertsWidget`, `IntegrationConnectorHealthWidget`, `IntegrationActiveOpsWidget`).
    - Consolidate `Activity` and `Connector analytics` into one **Activity & Telemetry** tab (`All Runs | Connector Telemetry` mode switcher, 4-card telemetry KPI strip, 4-tab Run Inspector with `Entities`, `Telemetry`, `API Logs`, and `Live Tail`, and `Share Preview`, gated by `UserCanViewConnectorAnalytics()`). Retain `ConnectorAnalyticsComponent` registered for backward-compatible deep links.
    - Compact Integrations Directory cards (Cards/Table view toggle, fixed footer wrapping and clipping, dark-mode delete dialog, null-credential fix, full run status badges), reorganize the Integration Detail toolbar into 4 sub-tabs (`Entity Maps`, `Schema, Drift & Actions`, `Schedules`, `Tuning & Settings`), and fix `VisualFieldEditorComponent` visible-index selection and save error checks.
    - Rebuild Schedules into a compact 52px fleet table, collision-free dynamic-lane 24-hour timeline, and shared `IntegrationScheduleDrawerComponent` backed by `MJ: Scheduled Jobs` GraphQL mutations.
    - Add `IntegrationFeedbackService`, `IntegrationToastHostComponent`, and `IntegrationErrorBannerComponent` across all tabs, fix `IntegrationDataService.ComputeKPIs` error-rate calculation, and remove 4 unused legacy components (`PipelinesComponent`, `MappingWorkspaceComponent`, `IntegrationCardComponent`, `RunHistoryPanelComponent`).
  - **`@memberjunction/ng-shared`**: Add `MOVED_NAV_ITEMS` redirect from `Integrations / Connector analytics` to `Integrations / Activity?view=telemetry` so legacy URLs and Home pins continue to open.
  - **`@memberjunction/ng-explorer-core` & `@memberjunction/ng-bootstrap`**: Update generated class registration and lazy feature manifests for the new Integration widgets and removed legacy components.

- 3c97651: Restore PostgreSQL runtime role schema/view/table grants and Open App schema grants, preserve action approval status during metadata sync pushes and repair PostgreSQL runtime action seed code, replay offline Redis invalidations on reconnect with bounded tracking and surgical connected-error retries, forward `MJAPI_URI` in `StartExplorer()` and make `MJEnvironmentConfig.AUTH_TYPE` optional, forward full PostgreSQL SSL config in `PostgreSQLCodeGenProvider.SetupDataSource`, and emit `MJWorkLogger` info/warn output in production.
- 93be090: Regenerate the class-registration manifests after #8062. Only the order and grouping of the registrations change; every manifest registers the same classes as before.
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
- Updated dependencies [d0bb415]
- Updated dependencies [ab2d896]
- Updated dependencies [1e799b1]
- Updated dependencies [80eec02]
- Updated dependencies [735d927]
- Updated dependencies [931edf2]
- Updated dependencies [b9e6492]
- Updated dependencies [8edf32e]
- Updated dependencies [fcf5588]
- Updated dependencies [f7ef7ab]
- Updated dependencies [f598ef7]
- Updated dependencies [99824b9]
- Updated dependencies [38d7d9e]
- Updated dependencies [68bdbe5]
- Updated dependencies [186da38]
- Updated dependencies [1056b62]
- Updated dependencies [6856ece]
- Updated dependencies [e75317f]
- Updated dependencies [44f9588]
- Updated dependencies [6365e92]
- Updated dependencies [c4d4cf1]
- Updated dependencies [2512dbb]
- Updated dependencies [fd477ef]
- Updated dependencies [93c5def]
- Updated dependencies [cefd3c7]
- Updated dependencies [7a6fce5]
- Updated dependencies [7416ce8]
- Updated dependencies [66f3be5]
- Updated dependencies [cb4a668]
- Updated dependencies [5dc7470]
- Updated dependencies [a3a8385]
- Updated dependencies [19cfc3a]
- Updated dependencies [519d751]
- Updated dependencies [add8582]
- Updated dependencies [c022714]
- Updated dependencies [9289779]
- Updated dependencies [c514159]
- Updated dependencies [7b1a4d9]
- Updated dependencies [5fdec2c]
- Updated dependencies [2bbabad]
- Updated dependencies [15b8d88]
- Updated dependencies [f690c3d]
- Updated dependencies [6483f0b]
- Updated dependencies [bdedecb]
- Updated dependencies [0d93e87]
- Updated dependencies [f1a0831]
- Updated dependencies [e87e567]
- Updated dependencies
- Updated dependencies [8b60706]
- Updated dependencies [3c97651]
- Updated dependencies [a8a7f80]
- Updated dependencies [a6f9b2d]
- Updated dependencies [786c6fe]
- Updated dependencies [0f27f10]
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [f64e92d]
- Updated dependencies [5b7ece6]
- Updated dependencies [e2c3f43]
- Updated dependencies [ae3ac16]
- Updated dependencies [22ac2f9]
- Updated dependencies [dc2c3ae]
- Updated dependencies [40b434c]
- Updated dependencies [f122ec3]
- Updated dependencies [65c2745]
- Updated dependencies [4c12d95]
- Updated dependencies [8dfd21b]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/core-entities@6.3.0-edge.7
  - @memberjunction/ng-dashboards@6.3.0-edge.7
  - @memberjunction/ng-explorer-settings@6.3.0-edge.7
  - @memberjunction/ng-explorer-core@6.3.0-edge.7
  - @memberjunction/ng-shared@6.3.0-edge.7
  - @memberjunction/ai-core-plus@6.3.0-edge.7
  - @memberjunction/ai-engine-base@6.3.0-edge.7
  - @memberjunction/ng-clustering@6.3.0-edge.7
  - @memberjunction/communication-types@6.3.0-edge.7
  - @memberjunction/ng-conversations@6.3.0-edge.7
  - @memberjunction/ng-core-entity-forms@6.3.0-edge.7
  - @memberjunction/ng-dashboard-viewer@6.3.0-edge.7
  - @memberjunction/ng-mj-livekit-room@6.3.0-edge.7
  - @memberjunction/ng-entity-viewer@6.3.0-edge.7
  - @memberjunction/feature-pipelines@6.3.0-edge.7
  - @memberjunction/ai-realtime-client@6.3.0-edge.7
  - @memberjunction/ng-auth-services@6.3.0-edge.7
  - @memberjunction/ng-base-forms@6.3.0-edge.7
  - @memberjunction/ng-artifacts@6.3.0-edge.7
  - @memberjunction/graphql-dataprovider@6.3.0-edge.7
  - @memberjunction/tours-runtime@6.3.0-edge.7
  - @memberjunction/ng-tours@6.3.0-edge.7
  - @memberjunction/ng-shared-generic@6.3.0-edge.7
  - @memberjunction/tag-engine-base@6.3.0-edge.7
  - @memberjunction/ai-vectors-memory@6.3.0-edge.7
  - @memberjunction/actions-base@6.3.0-edge.7
  - @memberjunction/ng-entity-action-ux@6.3.0-edge.7
  - @memberjunction/ng-file-storage@6.3.0-edge.7
  - @memberjunction/entity-communications-base@6.3.0-edge.7
  - @memberjunction/rubrics-base@6.3.0-edge.7

## 6.3.0-edge.6

### Minor Changes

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

- 23a7a6c: Prefer Gemini Live 1 for automatic realtime voice calls when a Google credential is available. Keep existing agent preferences and avatar routing, and offer Gemini Live Duplex 1 in the voice model picker. Live 1 supports typed and spoken turns. Duplex 1 lets both speakers talk at once and supports camera or screen input, overlapping captions and asynchronous tool calls.

  Share realtime transcript and usage handling in AI Core. Keep Gemini Duplex and GPT Live event processing in separate browser-safe provider packages used by the browser and server drivers.

  Keep an active voice call accessible outside Chat with a movable timer. Expand opens the floating controls. Minimize preserves the call, and ending it restores the usual chat button. Users can also minimize the screen share preview while continuing to share.

  During guided tours, check the current MJ view at each stop and offer screen sharing once when the call supports it. The user chooses what to share.

  Let agents find and open saved views directly from Data Explorer Home, including pinned views. Ask for a choice when multiple accessible views share a name.

  While sharing the current Explorer tab in a supported browser, users can separately allow agent navigation, typing in search and filter fields, and scrolling. Control ends when revoked, when the tab is hidden, or when the share changes or ends.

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
- bcdf4ca: Add the `MJ: Page Widget Types` (`PageWidgetType`) registry entity (SQL Server + PostgreSQL migrations), declarative external widget registration, same-origin island `frame-src` CSP support, and island conversion beacon helpers in `@memberjunction/public-pages-core`, provider-scoped TTL-cached DB hydration across `PagesDataAccess`, `PagesEdgeRouter`, and MJ Pages actions in `@memberjunction/server`, and `BasePageWidgetConfigComponent` dynamic inspector + palette/preview/direct-publish wiring in `@memberjunction/ng-pages` and Web Studio (`PagesResourceComponent`).
- 1d34911: Web Studio app. New `metadata/applications/.web-studio-application.json` and `metadata/application-roles/.web-studio-application-roles.json` declare the `Web Studio` application with strictly four tabs — Pages, Brand Kits, Split Tests and Visitors — accessible to UI, Developer and Integration roles. The new `WebStudioDashboardsModule` (`@memberjunction/ng-dashboards/web-studio-dashboards.module`) adds three Explorer surfaces over keyset-paginated real data: `BrandKitsResource` (live WCAG 2.1 AA palette audit via `CompileBrandKitCssVariables`, typography scale, logo assets, NeverInvent guardrails, effective GenerationPolicy, version history, CSS token export and a confirmed `PublishBrandKitVersion`), `SplitTestsResource` (KPI cards, variants table with Beta-Binomial 95% credible intervals, P(best) and z-test p-values computed from latest `MJ: Split Test Snapshots` or live from assignments + human engagement events, cumulative conversion and posterior SVG charts, guardrail evaluation, confirmed Pause/Resume and Promote) and `VisitorsResource` (live engagement stream with identity, page, variant and machine-traffic classification, search + filters, KPI cards and a profile & consent inspector). Explorer lazy config and Angular bootstrap manifests register the module, `@memberjunction/ng-pages` fixes block-list label truncation beside move/delete actions, and `packages/IntegrationTests/world/web-studio-seed.mjs` seeds the synthetic `Northstar Labs / Summit 2027` world.
- b1f263f: Web Studio Home widgets, responsive split-test charts and persisted layout preferences.
  - `@memberjunction/ng-dashboard-viewer`: `ComponentConfigPanelComponent` now implements `OnInit` to invoke `loadComponents()` when adding a new part with `config === null` (previously `BaseConfigPanel.set config` skipped `initFromConfig` when `null === null`, leaving the Component picker empty until edited).
  - `@memberjunction/ng-pages`: `BuildLineChart` / `BuildIntervalChart` accept optional `LineChartOptions` / `IntervalChartOptions` (measured `Width`, `Height`/`RowHeight`, `MaxHeight`) and keep chart height bounded at any width; `<mj-split-test-analytics>` measures its chart containers with `ResizeObserver` and renders SVGs 1:1 with CSS pixels, so the charts no longer balloon on wide and ultrawide screens. It also adds a `ChartLayout` (`split` / `stacked`) toggle, collapsible `CollapsedPanels`, and tighter variants-table container queries. `<mj-brand-kit-overview>` gains collapsible `CollapsedSections`; `PagesWorkspaceComponent` gains a resizable/collapsible page rail and a resizable/collapsible composer-preview split, persisted via `UserInfoEngine`.
  - `@memberjunction/ng-dashboards`: four compiled `BaseDashboardPart` widgets (`WebStudioPagesWidget`, `WebStudioBrandKitsWidget`, `WebStudioSplitTestsWidget`, `WebStudioVisitorsWidget`), plus `LoadWebStudioDashboardsWidgets()`. Brand Kits, Split Tests and Visitors persist per-user preferences (last selection, collapsed sections and panels, chart layout, inspector width and collapse, pause state, filters) via `MJ: User Settings`, and Visitors gains a keyboard-accessible inspector splitter.
  - Metadata: four `MJ: Components` rows (`ExecutionMode: Compiled`, `Category: Web Studio`) in `metadata/applications/.web-studio-application.json`.

### Patch Changes

- 77e695f: Core MJ Pages. The new zero-dependency `@memberjunction/public-pages-core` holds the typed page-spec AST, `ValidatePageSpec` / `SanitizePageSpec` (XSS-safe rich text, URL, CSS-token and JSON-LD handling), an extensible `BlockRegistry` with 12 core blocks and plugin/alias support, `CompileBrandKitCssVariables` with a WCAG contrast audit and automatic on-colors, and a nonce-protected SSR renderer with lazy web-component islands and a strict CSP builder. `@memberjunction/ng-public-host` now reuses its path, slug and URL helpers. MJServer mounts `PagesEdgeRouter` at `ApiRoute('/pages')` (custom domains, safe redirects and headers, `PublicEdgeGuard`, split-test assignment before render, pinned BrandKit styling, consent-aware `Page View` engagement events, a client beacon) and adds the `Pages: Create Page From Brief`, `Pages: Clone Page As Split Variant`, `Pages: Publish Page` and `Pages: Get Page Metrics` actions. The new `@memberjunction/ng-pages` widgets (`<mj-pages-workspace>`, `<mj-page-block-editor>`, `<mj-page-domains-panel>`) power the `PagesResource` Explorer dashboard. Server and Angular bootstrap manifests register the new classes, and Explorer core lazy-loads the Pages dashboard module.
- 2799136: Extract the Web Studio Brand Kit preview and Split Test analytics into reusable L2 widgets in `@memberjunction/ng-pages` — `<mj-brand-kit-overview>` (live WCAG 2.1 AA palette audit, typography, logos, NeverInvent, GenerationPolicy, optional usage summary, live `RefreshToken` recompute, malformed-JSON tolerant) and `<mj-split-test-analytics>` (KPIs, variants table, line + credible-interval charts, guardrails; 8 design-token series colors, de-collided end labels with leader lines and taller charts for 6+ arms, optional `AutoLoad` through `ProviderToUse`) — together with their L0 view-model, analytics, chart geometry and the shared keyset-paginated `LoadSplitTestAnalyticsData` loader. The Web Studio Brand Kits and Split Tests dashboards now render these widgets (Split Tests gains an "Open test" header action), and new custom `MJ: Brand Kits` and `MJ: Split Tests` entity forms lead with them. The moved helpers are no longer exported from `@memberjunction/ng-dashboards`; import them from `@memberjunction/ng-pages`. `MjEntityFormHostComponent` now forwards its bound `Provider` to every dynamically mounted form and form section, so their `ProviderToUse` honors the host's provider instead of falling back to the global `Metadata.Provider`.
- Updated dependencies [12e668d]
- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [1131671]
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [b7c2a8a]
- Updated dependencies [d953084]
- Updated dependencies [849fbd7]
- Updated dependencies [9bbe710]
- Updated dependencies [9455f9c]
- Updated dependencies [8ba47da]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [b214135]
- Updated dependencies [3a4d6b2]
- Updated dependencies [b338259]
- Updated dependencies [f074499]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [57a3e8c]
- Updated dependencies [bcbb4ed]
- Updated dependencies [88aa27f]
- Updated dependencies [57a3e8c]
- Updated dependencies [d8116b5]
- Updated dependencies [5f53d0e]
- Updated dependencies [434a681]
- Updated dependencies [976e255]
- Updated dependencies [4763f00]
- Updated dependencies [59fd3ff]
- Updated dependencies [f0507b7]
- Updated dependencies [e3eb91a]
- Updated dependencies [2b49e09]
- Updated dependencies [303c70b]
- Updated dependencies [a049ffd]
- Updated dependencies [94409e7]
- Updated dependencies [7335284]
- Updated dependencies [0a6bfe6]
- Updated dependencies [eaa1a53]
- Updated dependencies [950a469]
- Updated dependencies [3f9dda5]
- Updated dependencies [bcdf4ca]
- Updated dependencies [77e695f]
- Updated dependencies [efc5416]
- Updated dependencies [7764e64]
- Updated dependencies [b7aacb7]
- Updated dependencies [e055a4f]
- Updated dependencies [77c7987]
- Updated dependencies [0c72686]
- Updated dependencies [5305047]
- Updated dependencies [516f94f]
- Updated dependencies [daf4f82]
- Updated dependencies [1d34911]
- Updated dependencies [b1f263f]
- Updated dependencies [2799136]
- Updated dependencies [eae3313]
  - @memberjunction/ng-conversations@6.3.0-edge.6
  - @memberjunction/core@6.3.0-edge.6
  - @memberjunction/core-entities@6.3.0-edge.6
  - @memberjunction/graphql-dataprovider@6.3.0-edge.6
  - @memberjunction/ai-engine-base@6.3.0-edge.6
  - @memberjunction/ng-artifacts@6.3.0-edge.6
  - @memberjunction/ai-core-plus@6.3.0-edge.6
  - @memberjunction/ng-dashboards@6.3.0-edge.6
  - @memberjunction/ng-explorer-core@6.3.0-edge.6
  - @memberjunction/ai-vectors-memory@6.3.0-edge.6
  - @memberjunction/communication-types@6.3.0-edge.6
  - @memberjunction/ng-core-entity-forms@6.3.0-edge.6
  - @memberjunction/ng-entity-viewer@6.3.0-edge.6
  - @memberjunction/ng-base-forms@6.3.0-edge.6
  - @memberjunction/ai-realtime-client@6.3.0-edge.6
  - @memberjunction/ng-mj-livekit-room@6.3.0-edge.6
  - @memberjunction/ng-explorer-settings@6.3.0-edge.6
  - @memberjunction/ng-shared@6.3.0-edge.6
  - @memberjunction/ng-dashboard-viewer@6.3.0-edge.6
  - @memberjunction/feature-pipelines@6.3.0-edge.6
  - @memberjunction/tag-engine-base@6.3.0-edge.6
  - @memberjunction/actions-base@6.3.0-edge.6
  - @memberjunction/ng-auth-services@6.3.0-edge.6
  - @memberjunction/ng-clustering@6.3.0-edge.6
  - @memberjunction/ng-entity-action-ux@6.3.0-edge.6
  - @memberjunction/ng-file-storage@6.3.0-edge.6
  - @memberjunction/ng-shared-generic@6.3.0-edge.6
  - @memberjunction/entity-communications-base@6.3.0-edge.6
  - @memberjunction/rubrics-base@6.3.0-edge.6

## 6.3.0-edge.5

### Minor Changes

- 8d98e72: Implement the Data Explorer Command Studio (Option A) top-level experience, Home in-place multi-dashboard switching & editing, and dashboard rendering performance fixes:
  - Persistent collapsible/resizable left Entity & Schema Explorer rail (`<mj-split-pane>`) across Data Explorer Home and entity views, with instant filtering, `By App` / `Favs` / `A–Z` grouping, pinned views, and workspace shortcuts persisted via `UserInfoEngine`.
  - Redesigned Command Studio Home overview with KPI summary tiles, "Jump Back In — Saved Views" cards with scope filtering and pin persistence, Day-0 onboarding cards, workbench activity, and entity directory, with a consolidated single-row context strip above `<mj-view-workspace>`.
  - New cross-entity Saved Views Library (`UserViewsLibraryResource`) with scope tabs, entity/category/view-type filtering, gallery card and compact table views, preview drawer, `+ New View` entity picker, duplicate/delete actions, URL query-param round-trip, and agent context/tools.
  - Aligned `QueryBrowserResource` with Command Studio page chrome (`<mj-page-layout>`/`<mj-page-header>`/`<mj-page-body>` when standalone; suppressed when embedded in Admin) and wired `Data`, `Views`, `Queries`, and `Lists` into Data Explorer's default application navigation.
  - Consolidated the standalone `Lists` application (`Status: "Deprecated"`) into Data Explorer's `Lists` tab via the new Unified Lists Hub (`ListsHubResource`) with a resizable/collapsible Command Studio left rail persisted via `UserInfoEngine`, URL `?section=...` round-trip, and embedded Command Studio polish across All Lists, Shared With Me, View Refreshes, Set Operations, and Categories.
  - Unified Home dashboard switching & in-place editing: quiet single-gear menu (`Switch Dashboard ▸` 2-column visual icon-tile gallery on desktop / inline drill-in on mobile) listing Default Home, Pinned, and all accessible dashboards; swaps the active Home canvas in-place and persists `HomeApp.ActiveDashboardID` in `UserInfoEngine`; enables inline `Edit Dashboard` (`+ Add Part`, `Properties`, `Cancel`, `Save`) directly on Home for any editable Card Grid or Golden Layout dashboard.
  - Fixed dashboard multi-panel loading bottlenecks & stuck spinners: wrapped `QueryViewerComponent` and `BaseDashboardPart`/`ComponentPartComponent` post-`await` updates in `NgZone.run()` for ES2022 `async/await` + `OnPush`, stopped blocking `RunQuery` on parameter save, added `UserViewEngine`/`QueryEngine` cache-first lookup in `ViewPartComponent`/`QueryPartComponent`, and eliminated the Chart/Pivot initial double-fetch waterfall via `RequiresAllRecords`.
  - Fixed cross-app lazy loading for all 8 built-in compiled `BaseDashboardPart` dashboard widgets (`ActionsSummaryWidget`, `AIAgentActivityWidget`, `DataExplorerEntitiesWidget`, `SchedulingHealthWidget`, `SystemHealthWidget`, `HomeQuickAccessWidget`, `HomePinnedShortcutsWidget`, `HomeNotificationsSummaryWidget`) by passing string-literal keys to `@RegisterClass(BaseDashboardPart, '...')` and regenerating `LAZY_FEATURE_CONFIG` with their `BaseDashboardPart::*` lazy chunk entries.
- 8bd7a1d: Deliver the platform-wide User Views, Data Explorer, cross-stack viewing, and Explorer consolidation capabilities (with zero SQL migrations and declarative `metadata/` additions for view types, viewing components, User Views actions, Query Builder agent integration, and consolidated Explorer applications):
  - Extract the framework-agnostic L0 `@memberjunction/viewing-core` runtime (`ViewerQueryPlanner`, `FilterPillAdapter`, `GridEditSessionCore`, `WorkspaceDraftState`, `DataExplorerLayoutPrefsV1`, `ViewTypeRegistryCore`, `KanbanGroupingEngine`, `PivotAggregatorEngine`, `ChartSeriesEngine`, `CalendarPlacement`, and field/column/card formatters).
  - Upgrade `<mj-view-workspace>`, `DataExplorerDashboardComponent`, `UserViewResource`, and `<mj-entity-data-grid>` with `<mj-split-pane>`, `UserInfoEngine` preference persistence, FLS/RLS/concurrency-gated inline editing, FK lookup editor, context menus, `TransactionGroup` bulk edits, visual filter pills, `<mj-ai-filter-bar>` + `SmartFilterPreviewResolver` (`PreviewSmartFilter`), Alternate Base View selector, and the zero-cycle tabbed `RichRecordInspectorDrawerComponent`.
  - Add pluggable Kanban, Chart, and Pivot view types, `<mj-view-sharing-panel>` (`MJ: Resource Permissions` + `IsShared` sync), User View Categories, Pin to Home, Add to Dashboard, and columnar/keyset (`AfterKey`) query planning.
  - Support pure-TS utility parts (`language: "ts"`, `type: "utility"`), host `utilities.views` + `callbacks.OpenUserView` with default-deny `dataRequirements.views` allowlist and host FLS scrubbing, reusable viewing TSX/TS `ComponentSpec`s (`UserViewViewer`, `EntityDataGrid`, `FilterPillBar`, `KanbanBoard`, `PivotMatrix`, `RecordCardGrid`, `ViewingQueryHelpers`, `ViewingFilterHelpers`), Query Builder `Create User View` / `Update User View` / `List User Views` actions, and consolidated Explorer application routing (`MOVED_NAV_ITEMS`).

- deac234: Consolidate Explorer applications and standardize state persistence, deep-linking, layering, and design tokens:
  - Eliminate runtime browser storage across Explorer and Generic UI packages via `UserInfoEngine.Instance` settings and `BroadcastChannel`-backed cross-tab notification sync, adding typed persistent preferences and `<mj-split-pane>` support plus query-parameter deep-linking across built-in applications.
  - Enforce `RunView.FromMetadataProvider(...)` isolation in Explorer resources, relocate `FileBrowserResource` to `@memberjunction/ng-explorer-core`, relocate `RubricDriftResourceComponent` and `Communication/compliance/`, wire `SetAgentContext`/`SetAgentClientTools` on `UserViewResource`, Meet, Library/File Browser, Feedback, Credentials, Version History, and Rubrics resources, and align hotspot templates/styles with `mjButton` and `--mj-*` tokens.
  - Declaratively consolidate stock Explorer applications in `metadata/applications/` (folding `Agent Feedback` into `AI`, `File Browser` into `Library`, `Realtime Recordings` into `Notetaker`, `Login Studio` and `Theme Studio` into `Appearance Studio`, `Permissions` and `Credentials` into `Admin`, and relocating `Field Notes (Sample)` to `metadata-optional/mobile-app-sample/`) with full URL, Home pin, and saved-tab redirect compatibility via `MOVED_NAV_ITEMS`.
- 3d22d7c: Admin → Identity & Access gains a Security Center that replaces the Permissions section: an entity browser with field-level security status, the field × role matrix for Allow/Deny/No Access rules with an atomic Save All, the enable-and-snapshot flow for turning field-level security on, entity-level permissions as a second tab, and an effective-access simulator that previews unsaved edits for a user or a set of roles. The Admin containers also stop mounting two sections at once when a `?section=` link opens a tab that had a different section restored.

  The old Entity Permissions page is retired: its dashboard now points to the Security Center, and its PermissionDialog is removed. Four components that nothing rendered are removed too: `EntityPermissionsSelectorWithGridComponent`, `AgentPermissionsSlideoverComponent`, the conversations `ShareModalComponent` (conversation sharing uses the resource share dialog) and the Actions `SecurityPermissionsComponent` placeholder (`ActionsSecurityResource`).

  A browser tab that the shared worker dropped while the machine slept (or the tab was throttled) no longer hangs every data load until a reload: when the worker stops answering, the tab runs its own queries. A Save All that gives a role its first entity permission and sets field rules for it now saves in one batch.

- 8894a30: World-class User Views v2 across all 10 built-in ViewTypes, unified L0/L1 Kanban, Next-Gen Pivot & Chart Studio, Universal Live/Frozen Embeds in MJ Docs/Sheets/Slides, strongly-typed Agent Actions, Just Ask multi-view intelligence, and general-purpose ComponentSpec API documentation:
  - **L0 `@memberjunction/viewing-core`**: Added strongly-typed `ViewDisplayState` config contracts (`*ViewConfigSpec`), `VIEW_TYPE_CONFIG_SCHEMAS`, `ValidateTypedViewConfig()`, `EmbedContractSpec`, Kanban swimlanes/summaries/optimistic move state machine, Pivot multi-level hierarchies/subtotals/`% of Row|Col|Total`/heatmap bounds/matrix export, Chart dual-axis Combo Bar+Line + Scatter OLS trendlines, Calendar continuous multi-day span-bar lane packing & Agenda mode, Timeline Gantt engine, Grid conditional formatting & footer summaries, TagCloud aggregator, Cluster 2D convex hull & k-NN geometry, and Map spatial lasso utilities.
  - **Unified Kanban (`@memberjunction/ng-kanban` + `KanbanViewRenderer`)**: Upgraded `<mj-kanban-board>` with `ng-template` slots, calm-surface stage dots, WIP limits, column summaries, 44px collapsed rails, horizontal collapsible swimlanes, hover multi-select + Shift+click range, keyboard moves, inline quick-add, and cancelable `BeforeCardMove`/`AfterCardMove` (paired with `bizapps-tasks` migration).
  - **Next-Gen Pivot & Chart Studio (`@memberjunction/ng-charts` + `ng-entity-viewer`)**: Added L1 `<mj-combo-chart>` and `<mj-scatter-chart>`, 9-type visual Chart Gallery, floating Studio popover, interactive legend series toggling, PNG/SVG export, Pivot multi-level collapsible hierarchies, Heatmap/Data Bars, Excel/CSV matrix export, collapsible Field Wells drawer, and compact Home Dashboard card mode.
  - **Universal Live & Frozen Embeds (`DocumentLiveBlockEngine` + `@memberjunction/ng-artifacts`)**: Built `<mj-artifact-embed-frame>` and `<mj-universal-embed-picker>` wired into MJ Docs (`/embed` + live blocks), MJ Sheets (floating widgets + Saved View live tables), and MJ Slides (16:9 canvas + auto-freeze in Presentation Mode) with HMAC-signed `ViewTypeID + DisplayState` snapshots, viewer-scoped FLS scrubbing, and cycle protection.
  - **All 7 Remaining ViewTypes (10/10 Registry Coverage) & Unified Gantt**: Registered new `TagCloudViewType` (`<mj-word-cloud>` + drill-down), enabled `Cards` configuration (`SupportsConfiguration: 1`, Magazine/Masonry/Compact + field-role mapping), upgraded Map (floating mode bar, spatial lasso drill-down, geocoding health), Grid (sticky totals footer, conditional formatting, inline quick-add, column pinning, TSV copy), Timeline (unified onto `@memberjunction/ng-gantt` `<mj-gantt-chart>` shared with `bizapps-tasks`, DST-safe drag reschedule, `cursor: pointer`), Calendar (Agenda mode, multi-day spanning bars, `+N more` popover, mini-month, DST-safe drag), and Cluster (convex hulls, semantic labels, 2-sigma outliers, Save Cluster as List).
  - **Metadata-Driven `MJ: View Types.Configuration` Studio & Overview Previews**: Added `ViewType.Configuration` (`NVARCHAR(MAX) NULL`, `JSONType: ViewTypeConfiguration`, SQL Server + PostgreSQL migrations), upgraded `<mj-view-config-panel>` to support unified metadata-driven tab lists, per-tab pluggable `DriverClass` components, full custom prop-sheet takeover (`PropertySheetMode: 'custom'`), non-destructive ViewType switching, and `RequiresVisibleColumns` validation, and replaced hardcoded Data Explorer Overview card motifs with metadata-driven tokenized SVGs sanitized via strict allowlist `SanitizePreviewSvg`.
  - **Actions, Just Ask, Query Builder & Docs**: Added `ViewTypeConfigJson` validation to `Create/Update User View`, added `Get View Type Schema` action, extended `PreviewSmartFilter` Just Ask + Query Builder prompts across all 10 ViewTypes, and published `guides/VIEWING_COMPONENTS_API_GUIDE.md` + updated `guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md`.

### Patch Changes

- 66f2ee0: Regenerate the `ng-bootstrap` class-registration manifest: `TagEngineBase` moved from chunk 3 to chunk 4, so the committed manifest failed CI's freshness gate on `next`.
- Updated dependencies [d1ee189]
- Updated dependencies [0d6674c]
- Updated dependencies [62ddb9d]
- Updated dependencies [cdbe74b]
- Updated dependencies [eab6c5c]
- Updated dependencies [7bb2acf]
- Updated dependencies [c3d8b49]
- Updated dependencies [8d98e72]
- Updated dependencies [a5ca48e]
- Updated dependencies [583550d]
- Updated dependencies [8bd7a1d]
- Updated dependencies [0dff249]
- Updated dependencies [1084584]
- Updated dependencies [aa5876b]
- Updated dependencies [ae85973]
- Updated dependencies [4138979]
- Updated dependencies [8032d59]
- Updated dependencies [dfbd950]
- Updated dependencies [c6adc78]
- Updated dependencies [26f4e93]
- Updated dependencies [b2d3c8e]
- Updated dependencies [f1a1e37]
- Updated dependencies [a49cb28]
- Updated dependencies [57852d7]
- Updated dependencies [deac234]
- Updated dependencies [1ec9030]
- Updated dependencies [ff4f26e]
- Updated dependencies [30e7f45]
- Updated dependencies [c61bb75]
- Updated dependencies [7ef1ce4]
- Updated dependencies [f683a69]
- Updated dependencies [e8ca954]
- Updated dependencies [e566359]
- Updated dependencies [f06203a]
- Updated dependencies [d445f8c]
- Updated dependencies [7ba0ca6]
- Updated dependencies [c72a3e3]
- Updated dependencies [8ac2001]
- Updated dependencies [3d22d7c]
- Updated dependencies [5623123]
- Updated dependencies [706e28f]
- Updated dependencies [fa3c8ef]
- Updated dependencies [ed2e38b]
- Updated dependencies [0d6674c]
- Updated dependencies [69ab07b]
- Updated dependencies [35aefc0]
- Updated dependencies [529da2b]
- Updated dependencies [57852d7]
- Updated dependencies [20fe755]
- Updated dependencies [5158cc2]
- Updated dependencies [57852d7]
- Updated dependencies [8894a30]
  - @memberjunction/core@6.3.0-edge.5
  - @memberjunction/ng-entity-viewer@6.3.0-edge.5
  - @memberjunction/ng-clustering@6.3.0-edge.5
  - @memberjunction/communication-types@6.3.0-edge.5
  - @memberjunction/core-entities@6.3.0-edge.5
  - @memberjunction/entity-communications-base@6.3.0-edge.5
  - @memberjunction/ng-dashboards@6.3.0-edge.5
  - @memberjunction/ng-dashboard-viewer@6.3.0-edge.5
  - @memberjunction/ng-explorer-core@6.3.0-edge.5
  - @memberjunction/graphql-dataprovider@6.3.0-edge.5
  - @memberjunction/ng-base-forms@6.3.0-edge.5
  - @memberjunction/ng-shared@6.3.0-edge.5
  - @memberjunction/ng-conversations@6.3.0-edge.5
  - @memberjunction/ng-explorer-settings@6.3.0-edge.5
  - @memberjunction/ng-file-storage@6.3.0-edge.5
  - @memberjunction/ng-artifacts@6.3.0-edge.5
  - @memberjunction/actions-base@6.3.0-edge.5
  - @memberjunction/ng-auth-services@6.3.0-edge.5
  - @memberjunction/ai-core-plus@6.3.0-edge.5
  - @memberjunction/ng-core-entity-forms@6.3.0-edge.5
  - @memberjunction/ai-engine-base@6.3.0-edge.5
  - @memberjunction/feature-pipelines@6.3.0-edge.5
  - @memberjunction/tag-engine-base@6.3.0-edge.5
  - @memberjunction/ai-vectors-memory@6.3.0-edge.5
  - @memberjunction/ng-entity-action-ux@6.3.0-edge.5
  - @memberjunction/ng-shared-generic@6.3.0-edge.5
  - @memberjunction/rubrics-base@6.3.0-edge.5
  - @memberjunction/ai-realtime-client@6.3.0-edge.5

## 6.3.0-edge.4

### Minor Changes

- 432accc: Canon Post-Merge Follow-Ups Slice 6 (#7254): add `MJ: Graph Contradiction Sweep Verdicts` (`GraphContradictionSweepVerdict`) keyed by graph, pair, and both judge-visible SHA-256 fingerprints with unchanged-pair zero-call skipping, `$2.00` default Strong-tier spend cap + coverage reporting, and disabled scheduled job; record `StoppingDiagnostic` across early sweep exits and document unkeyed-failover fail-closed cost policy; add extracted-vs-persisted drop reconciliation, check-before-call disclosure, and readable `PreSweepContradictsEdges` labels; preserve A69 caller-copy redaction during proposal settlement; extend C15 `MJ: Record Changes` graph-scoped visibility, allow-list redaction, and `RunQuery`/SQL oracle hardening across proposals, proposal sources, and contradiction verdicts; and commit a fresh Strong-tier Gemini live measurement report.
- 0d74614: Add unified schema migration and AI-enabled CodeGen output for Canon Waves 6–8: extraction evaluation run and item persistence (`GraphExtractionEvaluationRun`, `GraphExtractionEvaluationItem` with D49/D59/D69 support), per-graph Canon health scorecard runs and typed D50/D51/D47 measures (`GraphScorecardRun`, `GraphScorecardMeasure`), metric threshold triggers and events (`GraphMetricTrigger`, `GraphMetricTriggerEvent` with `RunAsUserID`, `GraphID`, and filtered unique open-breach index), system-only API write flags for the 5 evidence tables (Decision A55), and two `GraphEdge` source/target lookup indexes matching active `GraphEngine` readers.
- 05b3c73: Add the unified `MJ: Meeting Providers` registry (Zoom, Microsoft Teams, Google Meet), nullable `MeetingProviderID` and server-set `ExternalTranscriptKey` columns with filtered unique index on `MJ: Transcripts`, and the per-user connected-account model (`MJ: User Connected Accounts` and server-only encrypted `MJ: User Connected Account Tokens` vault) with Native DB RLS, DB-layer immutability triggers, impersonation guards, and server-side security subclasses.
- 67d5c39: Add MJ Core normalized transcript substrate (`Transcript`, `TranscriptionRun`, `TranscriptSegment`) and pluggable notetaker substrate (`NotetakerType`, `NotetakerTemplate`, `NotetakerSession`, `NotetakerSessionParticipant`, `NotetakerRecordingShard`, `NotetakerNote`) with full CodeGen, PostgreSQL migration, native `sensitive` RLS metadata/reconciliation enrollment, non-destructive re-transcription segment reference resolution, server-side disclosure-before-recording shard enforcement, and PostgreSQL base-view `security_invoker`/`security_barrier` preservation plus live RLS catalog integrity inspection across CodeGen and startup health checks.
- 6e30e7a: Add unified Chief of Staff Waves 4 & 5 MJ Core schema, metadata, CodeGen outputs, channel-policy fallback resolver, and server-side provenance guard (`AIAgentUserPolicy.HomeConversationID` & auto-apply policy fields, normalized `AIAgentUserPolicyCommunicationChannel`, metadata-seeded `ConversationDetailSourceType` + `ConversationDetail.SourceTypeID`/`SourceEntityID`/`SourceRecordID`, `FieldSuggestion` grouping/evidence/undo columns, `CommunicationLog` inbound columns, `CommunicationEndpointPrincipal` verification columns, and `CommunicationSubscription`).
- eb9ec88: Implement Section 8A Wave 9 (first work surfaces & work activity): add `WorkSurfaceType`, owner-only `UserWorkSurfacePreference`, and owner-only observed-reference `WorkActivity` tables with Native DB RLS (`sensitive`) and SQL Server + PostgreSQL migrations, `BaseWorkSurfaceSource` with `MicrosoftMailSurface`, `GmailSurface`, `MicrosoftCalendarSurface`, and `GoogleCalendarSurface`, the disabled-by-default `WorkActivityAttentionPassDriver` scheduled job, disconnect/switch-off purge hooks, and the Chief of Staff "What Is Followed" dashboard page.
- 145b3d3: Add the MJ Explorer Web Notetaker Studio UI for browser-based meeting audio capture, live timestamped scratchpad notes, transcription, AI-enhanced notes, and MJ Doc artifact publishing. Includes the reusable L2 `<mj-notetaker-studio>` component, `GraphQLNotetakerTransport` covering all six `Notetaker.*` server Remote Operations, `BrowserNotetakerMediaHost` for microphone and optional browser tab audio capture into `MJOPUS1` shards, the thin L3 `NotetakerStudioResource` Explorer wrapper with `sessionId` query-param round-trip and read-only agent context/tools, and the Notetaker navigation item in the My Agents application.
- 5dbb9bf: Add `MJ: Meeting Provider Accounts` (`__mj.MeetingProviderAccount`, SQL Server + PostgreSQL) and extract meeting platform infrastructure into a dedicated `@memberjunction/meeting-providers` package (`MeetingProviderEngine`, 4-tier credential resolution precedence, Zoom/Teams/Google Meet recording catalog & bounded SSRF-validated downloads, deterministic path/naming templates, and `MeetingRecordingSyncService` with MJStorage upload & `MJ: Files` registration). Refactor `@memberjunction/core-actions` meeting actions into thin wrappers (`Create Platform Meeting`, `Get Meeting Transcript` with optional `DownloadRecordings`, and new `Sync Meeting Recordings` action) with declarative metadata.
- d764d60: Fix two regressions introduced in #7504:
  1. Regenerate browser class-registration manifests with built package declarations so unexported symbols from `@memberjunction/ng-auth-services` (subpath-only auth providers), `@memberjunction/ng-explorer-core`, and `@memberjunction/ng-dashboards` are excluded while retaining `@memberjunction/core-entities` registrations added in #7504.
  2. Remove the orphaned `DROP PROCEDURE [spCreateMeetingProvider]` block left behind in `migrations/v6/V202612091815__v6.3.x__Meeting_Provider_Accounts.sql` without a matching `CREATE PROCEDURE`, which broke SQL Server `mj sync push` on `MJ: Meeting Providers`.

- f0e2e42: Add generic email folder creation and batch mailbox organization, standardized structured permission/scope errors across communication providers and user-scoped actions, server-side incremental OAuth consent (`requestedScopes`), and a generic pluggable `invoke:handler` actionable command primitive with an inline chat popup OAuth consent handler (`connected-accounts:oauth-consent`).
- f0cea80: Add upgrade-safe layered Metadata Overrides schema (`Entity.AllowMetadataOverrides` and `MJ: Metadata Overrides`), two-layer fail-closed entity/field security backstop, canonical field-value codec, and save-time/delete-time validation (`MJMetadataOverrideEntityServer`).
  - Adds `Entity.AllowMetadataOverrides` (default-OFF) and enables the curated initial allow-list of 17 non-security configuration/behavioral entities on SQL Server and PostgreSQL.
  - Adds `__mj.MetadataOverride` (`ParentID`, `ApplicationID`, nullable `EntityID`, `EntityName`, `RecordID`, `FieldName`, `OverrideValue`, `StoredCoreValue`, `Status`, `ValidationErrorMessage`, `Reason`, `LastAppliedAt`, `LastCoreChangeDetectedAt`, `LastCoreChangeNotifiedAt`) opting into CodeGen-owned Slice 0 user-audit columns (`__mj_CreatedByUserID`, `__mj_UpdatedByUserID`) via `Entity.Configuration.TrackUserAuditColumns: true`, with layered filtered unique indexes (`UX_MetadataOverride_AppLayer`, `UX_MetadataOverride_InstallLayer`), polymorphic FK metadata, `spDeleteEntityWithCoreDependencies` entity-retirement orphaning, `Manage Metadata Overrides` authorization, entity permissions, and `Metadata Override Alert` notification type.
  - Adds shared authorization/status rules and canonical field-value codec (`SerializeOverrideFieldValue`, `DeserializeOverrideFieldValue`, `AreOverrideFieldValuesEqual`) in `@memberjunction/core-entities`.
  - Adds `MetadataOverrideSecurityPolicy` (hardcoded Layer 2 entity denylist unioned with `SENSITIVE_RLS_ENTITY_NAMES`, Layer 1 `AllowMetadataOverrides` gate, and Layer 3 field exclusions) and `MJMetadataOverrideEntityServer` (3-entrypoint authorization + `ReplayOnly` guard, `ParentID` cycle/target/layer-order enforcement, full cloned-target `ValidateAsync()`, and atomic child re-parenting on `Delete()`).

- b063e05: Add inline form-field Metadata Override badges, layer-chain inspector popovers, and Decision 3 direct-edit guard in `@memberjunction/ng-base-forms`, plus the dedicated Admin Metadata Overrides triage dashboard (`AdminMetadataOverridesResource`, wired to `ApplyMetadataOverrides` and added to Admin app navigation) in `@memberjunction/ng-dashboards` (Slice 6).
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

- eed908a: Predictive Studio PR 5: the agent as a drafter, and Feature Pipelines as a Predictive Studio input.
- 35eb436: Implement Slice 1 of the MJ Core Cross-Entity Record Access & Hierarchy RLS Framework:
  - Add the dual-DB core security substrate (`__mj.PrincipalGroupMember`, `__mj.RecordHierarchyClosure`, `__mj.RecordAccessGrant`, `__mj.EntityAccessPolicy`), `Entity.RecordAccessModel` (`'Catalog' | 'LegacyRowFilter' | 'RecordGrant'`) with active-filter fail-closed promotion triggers, `Entity.HasContainmentClosure`, `vwUserEffectivePrincipals` (8 branches excluding `SHARED_ANONYMOUS_USER_ID` across all branches), least-privilege database role grants, and `spDeleteEntityWithCoreDependencies` updates on both SQL Server and PostgreSQL.
  - Register `vwUserEffectivePrincipals` in `DEFAULT_SCHEMA_BOUND_HELPER_VIEWS` / `DEFAULT_SCHEMA_BOUND_HELPER_VIEW_SPECS`, enforce `EnforceRecordAccessModelInvariant`, exclude `RLS_HELPER_VIEW_SOURCE_ENTITIES` from user-row DB RLS across all rollout modes (`off` / `sensitive` / `all`), add typed `EntityRecordAccessModel` / `RecordAccessModel` / `HasContainmentClosure` metadata properties, and support `IEntityFieldHierarchyConfig` and `IEntityAccessPolicyConditionRule` JSON types.
  - Extend `BuildEntityTeardownPlan` and `entity-delete-fk-policy.json` to purge `PrincipalGroupMember.SourceEntityID`, `RecordAccessGrant.SourceEntityID`, and `EntityAccessPolicy.SourceEntityID` before nullable reference unlinks on app removal or entity deletion.

- 93c92f6: Add metadata-driven `MJ: User Connected Account Types`, migrate `MJ: User Connected Accounts` to mandatory `TypeID` + `Label`, introduce owner-only polymorphic `MJ: User Connected Account Bindings` with fail-closed enforcement across resolvers, and add the top-level "My Connected Accounts" Explorer app plus mirrored agent Connected Accounts tab.

### Patch Changes

- 503a1b6: Fix `CLASS_REGISTRATIONS_COUNT` mismatch (942 -> 943) in `@memberjunction/ng-bootstrap` class registration manifest after PR #7386 merged onto #7341.
- 6009d7d: Sync root `mj:manifest:ng-bootstrap-lite` exclusions with Wave 7's `BootstrapLite` exclusions (`@memberjunction/ng-core-entity-forms`, `@memberjunction/ng-conversations`) and refresh `@memberjunction/ng-bootstrap`'s committed class-registration manifest so CI manifest freshness checks pass cleanly.
- 35a7a9b: Add Live Call Agent Phase 2 reusable Two-Level Cards Channel, strict CSS-token-only DOMPurify sanitizer, RLS + provenance verification, and rich widget chrome/event props:
  - Two-level `Cards` channel contract (`RealtimeCard`, `RealtimeCardKind`, `RealtimeCardEntityLink`, `RealtimeCardProposedAction`, `CardsChannelState`), pure reducers (`DedupeKey` upsert preserving pin/feedback, dismiss, thumbs up/down, bounded 50-card cap), and reactive `CardsChannelStateEngine`.
  - Level 2 strict DOMPurify HTML sanitizer (`SanitizeRealtimeCardHtml`, `SanitizeRealtimeCardStyleValue`, `MJSafeRealtimeCardHtmlPipe`) enforcing a strict tag/attribute allowlist and `--mj-*` CSS custom-property-only color guard.
  - Server-side `CardsChannelServer` (`IRealtimeChannelServerDataAware`) with `RealtimeSessionProvenanceRegistry`, `ValidateRealtimeCardEntityLinks` (entity metadata + `CanRead` + live RLS `RunView` as `contextUser` + session provenance), and `ValidateRealtimeCardLinks` GraphQL query.
  - Client-side `RealtimeCardsChannel` (`DisplayPolicy: 'on-demand'`, `DefaultAvailability: 'opt-in'`, `MaxExposure: 'state'`, agent verbs + `InvokableBy: 'user'` verbs) and `--mj-*` tokenized `RealtimeCardsSurfaceComponent` / `RealtimeCardItemComponent` with CSS containment and `[data-mj-action-id]` delegation.
  - Extended `RealtimeUiInputs` / `ResolveRealtimeUi` (`showHeader`, `showOrb`, `showTranscript`, `showComposer`, `showChannelTabs`, `surfaceOnly`), narrowing inputs, and router-free semantic events (`OpenEntityRecord`, `OpenApp`, `OpenUrl`, `RunProposedAction`) forwarded cleanly through `<mj-realtime-session-overlay>` and `<mj-realtime-widget>`.
- 87c7784: Add the database-level Row-Level Security enforcement layer (shipped switched off by default):
  - Adds `EnforcementAnalysis`, `EnforcementLayer` (`Native` / `View` / `Application`), and `EnforcementAnalyzedAt` columns to `__mj.RowLevelSecurityFilter` on SQL Server and PostgreSQL, and schema-binds `__mj.vwUserHeldAuthorizations` (`WITH SCHEMABINDING` on SQL Server; `security_invoker = true, security_barrier = true` on PostgreSQL).
  - Consolidates provider session-identity stamping into the generic `GenericDatabaseProvider` template (`PrepareSameBatchRLSStampForProvider` / `ExecuteWithTransactionLocalRLSStampForProvider`) with explicit-user precedence, fail-closed guards, and rollback/discard hardening.
  - Adds the deterministic `@memberjunction/sql-parser` RLS classifier (`ClassifyRowLevelSecurityFilter`, `RewriteFilterForNativeEnforcement`, `FindForbiddenRLSObjectReferences`), `IRowLevelSecurityEnforcementDriver`, generic `BuildRLSAllowedExpression` + Deny-row subtraction, per-operation native policy retention, PG dependent joining-view `security_invoker` propagation, rollout orchestrator (`off` / `sensitive` / `all` + bootstrap-entity lockout guard + startup Application-layer warnings), and SQL-only `SQLServerRLSEnforcementDriver` / `PostgreSQLRLSEnforcementDriver`.
  - Integrates filter re-classification and rollout-gated DDL emission into CodeGenLib and `MJRowLevelSecurityFilterEntityServer`, and unifies empty-identity `NULL` semantics across application-layer `RowLevelSecurityFilterInfo` and native policies.
    - **Behavioral note (applies even with `rlsEnforcement.mode = 'off'`):** `RowLevelSecurityFilterInfo.MarkupFilterText` and `MarkupFilterParameterized` now substitute SQL `NULL` (instead of `''`) for empty/absent whole-literal identity tokens (`'{{UserEmail}}'`, `'{{ScopeResourceID}}'`, `'{{ScopeResourceType}}'`), failing closed on negation predicates (`Email <> '{{UserEmail}}'`). Zero shipped MJ/Open App filters are affected; custom filters written as `'{{ScopeResourceID}}' = '' OR ...` should be updated to `'{{ScopeResourceID}}' IS NULL OR ...`.
  - Adds dual-DB live driver DDL parity verification (`NRP11`, including Deny subtraction, per-operation writes, PG dependent joining views, PG `SECURITY DEFINER` non-bypass owner, cross-table enforced policy composition, and IS-A parent-join inheritance), the `MJ_RLS_STAMPING_CENSUS=1` CI unstamped-caller census gate (including OpenApp engine stamping), sensitive-entity `BaseEngine` audit test, Angular enforcement-layer badges (`RLSEnforcementBadgePanel` & `EntityPermissionsGridComponent`), and updated `guides/NATIVE_RLS_GUIDE.md`.
- Updated dependencies [32c926a]
- Updated dependencies [ae99cbd]
- Updated dependencies [ec563e0]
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
- Updated dependencies [b2939c5]
- Updated dependencies [9ccfb50]
- Updated dependencies [d14a61c]
- Updated dependencies [0575706]
- Updated dependencies [a49ca77]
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
- Updated dependencies [67d5c39]
- Updated dependencies [6e30e7a]
- Updated dependencies [2226ab6]
- Updated dependencies [eb9ec88]
- Updated dependencies [480934f]
- Updated dependencies [f1087c9]
- Updated dependencies [c42ab64]
- Updated dependencies [1cab9bb]
- Updated dependencies [145b3d3]
- Updated dependencies [5dbb9bf]
- Updated dependencies [d0fb2e8]
- Updated dependencies [e384333]
- Updated dependencies [b122654]
- Updated dependencies [bdd16a9]
- Updated dependencies [d764d60]
- Updated dependencies [5553c61]
- Updated dependencies [87241a9]
- Updated dependencies [f17034f]
- Updated dependencies [ca83408]
- Updated dependencies [c1d4bf0]
- Updated dependencies [6c35549]
- Updated dependencies [b770f6c]
- Updated dependencies [7b42200]
- Updated dependencies [7394157]
- Updated dependencies [8a333a1]
- Updated dependencies [6f3880c]
- Updated dependencies [99e9bbe]
- Updated dependencies [01848f5]
- Updated dependencies [17ec131]
- Updated dependencies [aeef8d7]
- Updated dependencies [41f9a49]
- Updated dependencies [1aa7a89]
- Updated dependencies [31b3b9c]
- Updated dependencies [a337cd9]
- Updated dependencies [ed086a0]
- Updated dependencies [2e2c80e]
- Updated dependencies [14efaa9]
- Updated dependencies [7bbc70e]
- Updated dependencies [a6ae336]
- Updated dependencies [8c7acb8]
- Updated dependencies [de0e568]
- Updated dependencies [f0e2e42]
- Updated dependencies [312ea76]
- Updated dependencies [1b9337e]
- Updated dependencies [f208eb1]
- Updated dependencies [a02f882]
- Updated dependencies [311bca9]
- Updated dependencies [d9d8eb4]
- Updated dependencies [85b30ba]
- Updated dependencies [4200141]
- Updated dependencies [8e8b713]
- Updated dependencies [8b89d4c]
- Updated dependencies [f97a902]
- Updated dependencies [590017c]
- Updated dependencies [35a7a9b]
- Updated dependencies [395ee43]
- Updated dependencies [cb62cb6]
- Updated dependencies [68b4778]
- Updated dependencies [0107be8]
- Updated dependencies [f0cea80]
- Updated dependencies [8755efd]
- Updated dependencies [b063e05]
- Updated dependencies [10e23d3]
- Updated dependencies [e7dcc1d]
- Updated dependencies [611f4a4]
- Updated dependencies [8d1a878]
- Updated dependencies [c8d0121]
- Updated dependencies [9745fa2]
- Updated dependencies [25291eb]
- Updated dependencies [8713092]
- Updated dependencies [272c84c]
- Updated dependencies [4c95973]
- Updated dependencies [07f49b8]
- Updated dependencies [29f39b5]
- Updated dependencies [569a39a]
- Updated dependencies [eed908a]
- Updated dependencies [4ba07bc]
- Updated dependencies [7f8082b]
- Updated dependencies [9fa8076]
- Updated dependencies [286b142]
- Updated dependencies [35eb436]
- Updated dependencies [aec9c43]
- Updated dependencies [0cea10e]
- Updated dependencies [36cec8a]
- Updated dependencies [7bb3e24]
- Updated dependencies [d2c20d6]
- Updated dependencies [33cdef4]
- Updated dependencies [f58e880]
- Updated dependencies [87c7784]
- Updated dependencies [7ae044e]
- Updated dependencies [b9cb4a1]
- Updated dependencies [b3f7d63]
- Updated dependencies [f4d0a03]
- Updated dependencies [5e825ad]
- Updated dependencies [bf49056]
- Updated dependencies [3ffb4e4]
- Updated dependencies [93c92f6]
- Updated dependencies [4abeff5]
  - @memberjunction/ng-dashboard-viewer@6.3.0-edge.4
  - @memberjunction/ng-explorer-core@6.3.0-edge.4
  - @memberjunction/core@6.3.0-edge.4
  - @memberjunction/ai-engine-base@6.3.0-edge.4
  - @memberjunction/ng-conversations@6.3.0-edge.4
  - @memberjunction/ng-dashboards@6.3.0-edge.4
  - @memberjunction/core-entities@6.3.0-edge.4
  - @memberjunction/ng-core-entity-forms@6.3.0-edge.4
  - @memberjunction/ai-core-plus@6.3.0-edge.4
  - @memberjunction/feature-pipelines@6.3.0-edge.4
  - @memberjunction/graphql-dataprovider@6.3.0-edge.4
  - @memberjunction/communication-types@6.3.0-edge.4
  - @memberjunction/ng-base-forms@6.3.0-edge.4
  - @memberjunction/ng-artifacts@6.3.0-edge.4
  - @memberjunction/ng-entity-viewer@6.3.0-edge.4
  - @memberjunction/ng-explorer-settings@6.3.0-edge.4
  - @memberjunction/ng-file-storage@6.3.0-edge.4
  - @memberjunction/ng-shared-generic@6.3.0-edge.4
  - @memberjunction/ai-realtime-client@6.3.0-edge.4
  - @memberjunction/actions-base@6.3.0-edge.4
  - @memberjunction/tag-engine-base@6.3.0-edge.4
  - @memberjunction/ai-vectors-memory@6.3.0-edge.4
  - @memberjunction/ng-shared@6.3.0-edge.4
  - @memberjunction/ng-auth-services@6.3.0-edge.4
  - @memberjunction/ng-clustering@6.3.0-edge.4
  - @memberjunction/ng-entity-action-ux@6.3.0-edge.4
  - @memberjunction/entity-communications-base@6.3.0-edge.4
  - @memberjunction/rubrics-base@6.3.0-edge.4

## 6.3.0-edge.3

### Minor Changes

- f1c190c: BaseAgent Refactor Slice s13: Add `AIAgentStepType` metadata table and `StepTypeID` foreign keys (`AIAgentRunStep`, `AIAgentStep`) with `'Custom'` step type support, seed the 14 built-in step types in `metadata/agent-step-types`, introduce `BaseAgentStepHandler` and `AgentStepTypeRegistry` (Extension Point #1) replacing hardcoded step switches and type casts, wire per-agent `helperPlugins` resolution (Extension Point #3) with admin-only write checks and hard rejection of code-only security seams (`limits`, `actionPolicy`), and add comprehensive extension-point tests.
- e7a45da: Wave 0.1 Canon Full-Run Schema: adds `GraphPermission`, `SearchScopeGraph`, `AIAgentNoteSource`, `AIAgentLearningCycleProposal`, `AIAgentLearningCycleProposalSource`, `AIAgentContextItem`, additive Canon/learning/graph columns (`Provisional` status, concept effective dates, edge authority tier override, graph stale/non-human publish policies, `AIAgent.AllowInFlightMemorySearch`), SQL Server and PostgreSQL migrations, `spDeleteEntityWithCoreDependencies` updates, CodeGen entity/GraphQL/Angular artifacts, `IAgentContextItemDetails` JSONType, and polymorphic FK metadata bindings.
- 0dafd1c: Wave 0.2 Canon Metadata: seeds `AuthoritativeFor` edge type and `MJ: Content Sources` / `MJ: Content Items` → `MJ: Graph Concepts` endpoints (D17), registers the `Graph Permissions` permission domain and `MJGraphPermissionProvider` in `@memberjunction/core-entities` and bootstrap class manifests (D3), adds D4 default `UI` Read access on `MJ Canon` paired with the `UI: Accessible Graphs` fail-closed RLS filter and graph type table permissions, and seeds D30 `Knowledge Hub` autonomy settings defaulting every decision class to `Review` with switched-off capabilities disabled.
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

### Patch Changes

- 6f48f8e: Modernize the `MJ: AI Agents` entity form onto MemberJunction's modern forms architecture (`<mj-record-form-container>`, left-nav rail via `AIAgentFormPolicy`, modular `BaseFormPanel` contributions, and `BaseFormToolbarAction` buttons):
  - Replace the 4,154-line monolithic custom AI Agent form override with a lightweight host (`MJAIAgentFormComponentExtended`) rendering through the CodeGen-generated form template and coordinating agent-type resolution + atomic `TransactionGroup` saves.
  - Add Option B ("Overview Cockpit + Focused Rail") modular `BaseFormPanel` contributions under `src/lib/panels/ai-agents/`:
    - **Overview Cockpit** (`AgentOverviewPanel`): inline-editable hero in Edit Mode, 30-day async KPI strip, agent-type-aware architecture preview (Flow topology, 4-stage Loop Reasoning Blueprint, Realtime Voice & Bridge Pipeline), and clickable capability bento cards.
    - **Dynamic Agent-Type Studio** (`AgentTypeStudioPanel`): self-gates on `AgentType.UIFormSectionKey` (so Flow agents get Flow Studio right below Overview and future custom agent types plug in automatically, while Loop agents stay uncluttered), preserves canvas state across rail switches, participates in atomic save + dirty indicators, and adds an optional **Overlay Latest Run** trace ribbon.
    - **Prompts & Models**, **Capabilities** (tabbed Actions / Sub-Agents / Skills / Client Tools), **Knowledge & Memory**, **Guardrails & Payload** (replacing `runtimeLimitsExecutionSettings` & `payloadDataFlow` to avoid duplicate inputs), **Runs & Sessions**, and **Invocations & Rubrics**.
  - Register `Run` and `Access` as declarative `BaseFormToolbarAction` buttons on `MJ: AI Agents`.
  - Update generated Angular bootstrap class registration manifests and replace obsolete legacy form tests with focused unit and DOM test suites.

- Updated dependencies [574531f]
- Updated dependencies [6f48f8e]
- Updated dependencies [a7b17a7]
- Updated dependencies [acb958e]
- Updated dependencies [00cb061]
- Updated dependencies [746f69d]
- Updated dependencies [1be3deb]
- Updated dependencies [f1c190c]
- Updated dependencies [bed80a1]
- Updated dependencies [e7a45da]
- Updated dependencies [0dafd1c]
- Updated dependencies [3a1d657]
- Updated dependencies [66c73a9]
- Updated dependencies [3d45d8d]
- Updated dependencies [c1bcf3e]
- Updated dependencies [27fb947]
- Updated dependencies [082de8a]
- Updated dependencies [c0a0ef2]
- Updated dependencies [ee1eeae]
- Updated dependencies [313d7a2]
- Updated dependencies [89a6921]
- Updated dependencies [8b16556]
- Updated dependencies [4a27c7b]
- Updated dependencies [830ddbf]
- Updated dependencies [ca9418e]
- Updated dependencies [a982798]
- Updated dependencies [f65b93e]
- Updated dependencies [c47b85b]
- Updated dependencies [c018b28]
- Updated dependencies [0c36252]
- Updated dependencies [290aa17]
- Updated dependencies [47eb980]
- Updated dependencies [a944b44]
- Updated dependencies [13016b4]
- Updated dependencies [8078ce4]
- Updated dependencies [bd20bab]
- Updated dependencies [bd20bab]
- Updated dependencies [77de7d0]
- Updated dependencies [2e5ff2f]
- Updated dependencies [be86b49]
- Updated dependencies [5e2a660]
- Updated dependencies [fb1cc5c]
- Updated dependencies [f386d68]
- Updated dependencies [149dc9c]
- Updated dependencies [5f12dcd]
- Updated dependencies [b628e28]
- Updated dependencies [44fb6a6]
- Updated dependencies [71817de]
- Updated dependencies [72dbdb2]
- Updated dependencies [c9251cb]
- Updated dependencies [3044271]
- Updated dependencies [8033099]
- Updated dependencies [78d5b71]
- Updated dependencies [497b754]
- Updated dependencies [619fbbd]
- Updated dependencies [005b4e6]
- Updated dependencies [134a790]
- Updated dependencies [09041a8]
  - @memberjunction/core-entities@6.3.0-edge.3
  - @memberjunction/ai-core-plus@6.3.0-edge.3
  - @memberjunction/ai-engine-base@6.3.0-edge.3
  - @memberjunction/ng-core-entity-forms@6.3.0-edge.3
  - @memberjunction/core@6.3.0-edge.3
  - @memberjunction/ng-shared@6.3.0-edge.3
  - @memberjunction/actions-base@6.3.0-edge.3
  - @memberjunction/ng-dashboard-viewer@6.3.0-edge.3
  - @memberjunction/ng-dashboards@6.3.0-edge.3
  - @memberjunction/ng-explorer-core@6.3.0-edge.3
  - @memberjunction/ng-explorer-settings@6.3.0-edge.3
  - @memberjunction/ng-conversations@6.3.0-edge.3
  - @memberjunction/graphql-dataprovider@6.3.0-edge.3
  - @memberjunction/ng-artifacts@6.3.0-edge.3
  - @memberjunction/ng-base-forms@6.3.0-edge.3
  - @memberjunction/feature-pipelines@6.3.0-edge.3
  - @memberjunction/tag-engine-base@6.3.0-edge.3
  - @memberjunction/ng-clustering@6.3.0-edge.3
  - @memberjunction/ng-entity-action-ux@6.3.0-edge.3
  - @memberjunction/ng-entity-viewer@6.3.0-edge.3
  - @memberjunction/ng-file-storage@6.3.0-edge.3
  - @memberjunction/ng-shared-generic@6.3.0-edge.3
  - @memberjunction/communication-types@6.3.0-edge.3
  - @memberjunction/entity-communications-base@6.3.0-edge.3
  - @memberjunction/ai-vectors-memory@6.3.0-edge.3
  - @memberjunction/ng-auth-services@6.3.0-edge.3
  - @memberjunction/rubrics-base@6.3.0-edge.3
  - @memberjunction/ai-realtime-client@6.3.0-edge.3

## 6.3.0-edge.2

### Minor Changes

- 3c70bf7: Add AssemblyAI's current voice stack as a realtime model. `AssemblyAIVoiceRealtime` runs STT 3.7 Realtime Agent, an LLM Gateway model and TTS-1 as one voice agent inside MJAPI, and replaces the Voice Agent API that AssemblyAI retires on February 1, 2027 (`AssemblyAIRealtime`, unchanged here). Set `AI_VENDOR_API_KEY__AssemblyAIVoiceRealtime` to use it. MJAPI's realtime proxy can now connect a browser to an upstream that runs inside the process (`RealtimeProxyIssueParams.OpenInProcess`), so such a driver needs no host of its own and the prompt, tools and key stay on the server.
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

- 798fe51: Relocate `@memberjunction/ng-auth-services` from `packages/Angular/Explorer/auth-services` to `packages/Angular/Generic/auth-services` and set `mjUILayer` to `widgets` so non-Explorer Angular applications can reuse authentication services and login UI without Explorer coupling.
- Updated dependencies [4d51997]
- Updated dependencies [c6b3913]
- Updated dependencies [f41ea95]
- Updated dependencies [0360f3f]
- Updated dependencies [a87fe90]
- Updated dependencies [3c70bf7]
- Updated dependencies [2f41586]
- Updated dependencies [03e803d]
- Updated dependencies [30460b0]
- Updated dependencies [4fe5106]
- Updated dependencies [cd98580]
- Updated dependencies [346cdf3]
- Updated dependencies [916fe91]
- Updated dependencies [e6b15b9]
- Updated dependencies [8289a9d]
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
- Updated dependencies [7df9dfd]
- Updated dependencies [4feb8ad]
- Updated dependencies [60b406c]
- Updated dependencies [d7a630c]
- Updated dependencies [31f66b3]
- Updated dependencies [59afb5f]
- Updated dependencies [1d4a3f0]
- Updated dependencies [7690d8d]
- Updated dependencies [9499d4b]
- Updated dependencies [8369c1c]
- Updated dependencies [d635ec5]
- Updated dependencies [5f514f2]
- Updated dependencies [798fe51]
- Updated dependencies [3d5adab]
- Updated dependencies [0a24be3]
- Updated dependencies [9471265]
- Updated dependencies [d529e66]
- Updated dependencies [942e220]
- Updated dependencies [df69cd5]
- Updated dependencies [62f6560]
- Updated dependencies [ba46ec9]
- Updated dependencies [346795c]
- Updated dependencies [6d26f4f]
- Updated dependencies [a5dbc84]
- Updated dependencies [c63e493]
- Updated dependencies [96bf010]
- Updated dependencies [b7ee801]
- Updated dependencies [93dbc99]
- Updated dependencies [193d979]
- Updated dependencies [ef8c489]
- Updated dependencies [49a5866]
- Updated dependencies [66258b1]
- Updated dependencies [375f9f1]
- Updated dependencies [6cd3f38]
- Updated dependencies [97cf34a]
- Updated dependencies [dccf367]
- Updated dependencies [ab9f8e8]
  - @memberjunction/ai-core-plus@6.3.0-edge.2
  - @memberjunction/ai-engine-base@6.3.0-edge.2
  - @memberjunction/core-entities@6.3.0-edge.2
  - @memberjunction/ng-conversations@6.3.0-edge.2
  - @memberjunction/ng-core-entity-forms@6.3.0-edge.2
  - @memberjunction/ng-dashboards@6.3.0-edge.2
  - @memberjunction/ng-explorer-core@6.3.0-edge.2
  - @memberjunction/core@6.3.0-edge.2
  - @memberjunction/ng-artifacts@6.3.0-edge.2
  - @memberjunction/ai-realtime-client@6.3.0-edge.2
  - @memberjunction/communication-types@6.3.0-edge.2
  - @memberjunction/entity-communications-base@6.3.0-edge.2
  - @memberjunction/ng-base-forms@6.3.0-edge.2
  - @memberjunction/graphql-dataprovider@6.3.0-edge.2
  - @memberjunction/ng-dashboard-viewer@6.3.0-edge.2
  - @memberjunction/ng-shared@6.3.0-edge.2
  - @memberjunction/ng-auth-services@6.3.0-edge.2
  - @memberjunction/feature-pipelines@6.3.0-edge.2
  - @memberjunction/actions-base@6.3.0-edge.2
  - @memberjunction/ng-shared-generic@6.3.0-edge.2
  - @memberjunction/ng-entity-viewer@6.3.0-edge.2
  - @memberjunction/ng-clustering@6.3.0-edge.2
  - @memberjunction/tag-engine-base@6.3.0-edge.2
  - @memberjunction/ng-explorer-settings@6.3.0-edge.2
  - @memberjunction/ng-entity-action-ux@6.3.0-edge.2
  - @memberjunction/ng-file-storage@6.3.0-edge.2
  - @memberjunction/ai-vectors-memory@6.3.0-edge.2
  - @memberjunction/rubrics-base@6.3.0-edge.2

## 6.3.0-edge.1

### Minor Changes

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

- fff3a52: Waves 5.4, 5.5, and 5.6 performance & bundle-splitting improvements:
  - **Wave 5.4**: Lazy `EntityInfo.Fields` / `EntityFieldInfo` instantiation on first field access, native structured-clone IndexedDB metadata caching in `ProviderBase` / `BrowserIndexedDBStorageProvider`, and `IT128 PB20` hydration benchmarks.
  - **Wave 5.5**: Added `@memberjunction/ng-bootstrap/types` secondary entry point to decouple `ng-explorer-app` from eager dashboard registrations, switched `MarkdownArtifactViewerComponent` to `ChangeDetectionStrategy.OnPush`, and extended `check-browser-manifest-leakage.mjs` with bundle-splitting regression guards.
  - **Wave 5.6**: Added `@memberjunction/ng-auth-services/preload` lightweight entry point for `MJExplorer/src/main.ts` and decoupled `@memberjunction/core-entities/schemas` Zod schemas from entity classes (with CodeGen support).
- 6ea73e6: Wave 5 UI bundle splitting, lazy loading, and ESBuild script minification safety:
  - `@memberjunction/global`, `@memberjunction/core`: `BaseSingleton` detects a name-mangled build (its own class name no longer reads `BaseSingleton`) and then keys unstamped singletons by constructor, so unrelated classes the minifier gave the same name — even with byte-identical source — never share an instance. With real class names (Node, dev builds) it keys by name exactly as before, so duplicate copies of a class still share one instance even when their package versions differ. Stamped names and explicit `getInstance(className)` keys work in both modes. `BaseEngineRegistry` resolves names via `GetClassName` and registers a different engine class whose name is already taken under `Name#2`, `Name#3`… instead of overwriting the first engine's registration.
  - `@memberjunction/ng-auth-services`, `@memberjunction/ng-bootstrap`, `@memberjunction/ng-bootstrap-lite`: Move the seven built-in auth providers out of the main barrel into dedicated subpath exports (`./msal`, `./auth0`, `./okta`, `./cognito`, `./workos`, `./magic-link`, `./local-dev`), declare provider files in `sideEffects`, extract `HasMagicLinkSessionToken` to a zero-dependency helper, and add `LoadAuthProvider`/`PreloadActiveAuthProvider` so Explorer loads only the active IdP SDK before bootstrapping `AppModule` while `@memberjunction/ng-bootstrap` retains eager registration via `EAGER_AUTH_PROVIDERS`.
  - `@memberjunction/ng-explorer-settings`, `@memberjunction/ng-dashboards`, `@memberjunction/ng-explorer-core`, `@memberjunction/ng-explorer-modules`: Extract lightweight `UserSettingsModule` (`./user-settings.module`) and `DashboardEditorModule` (`./dashboard-editor.module`), sever unused `AITestHarnessModule` plus eager `CoreDashboardsModule` / `ExplorerSettingsModule` imports from `ExplorerCoreModule`, `ShellModule`, `ProfileDialogComponent`, and `MJExplorerModulesBundle`, and split `LiveKitRoomResource`, `HumanHandoffConsoleResource`, and `MeetingsResource` into a lazy `LiveKitResourcesModule` registered via `LIVEKIT_LAZY_FEATURE_CONFIG`.
  - `MJExplorer`: Enable `optimization.scripts = true` in `production` and `staging`, switch `main.ts` from `platformBrowserDynamic` to AOT `platformBrowser` with `PreloadActiveAuthProvider`, move `@angular/compiler` to `devDependencies` (removing `@angular/platform-browser-dynamic`), and remove unused MSAL imports from `AppModule`.

- 44f7869: Wave 4.2a Angular idle CPU, FK record-name microtask coalescing, `AngularGraphQLDataProvider` background transport hook, and O(1) streaming markdown:
  - `@memberjunction/graphql-dataprovider`: coalesce concurrent `GetEntityRecordName` cache misses within a microtask tick into a single batched `GetEntityRecordNames` query, add framework-neutral `ExecuteInBackgroundScope` hook on `GraphQLDataProvider` around WebSocket setup/watchdogs/subscriptions/timers, and support pre-constructed or `ClassFactory`-registered provider subclasses in `SetupGraphQLClient` and `ConnectGraphQLClient`.
  - `@memberjunction/ng-shared-generic`, `@memberjunction/ng-bootstrap`, `@memberjunction/ng-workspace-initializer`, `@memberjunction/ng-realtime-widget`: add `@RegisterClass(GraphQLDataProvider)` `AngularGraphQLDataProvider` + `SetupAngularGraphQLClient` / `ConnectAngularGraphQLClient` delegating `ExecuteInBackgroundScope` to `NgZone.runOutsideAngular` so WebSocket traffic never triggers spurious Angular change-detection ticks while keeping `@memberjunction/graphql-dataprovider` 100% framework-agnostic.
  - `@memberjunction/ng-markdown`: memoize `Marked` configuration in `MarkdownService` and incrementally render only the uncommitted tail block in `MarkdownComponent` during streaming (`O(1)` per chunk instead of `O(N^2)` full-document re-parse and `innerHTML` replacement).
  - `@memberjunction/ng-base-forms`: replace unconditional 200ms `NgZone` dirty-state `setInterval` polling in `MjRecordFormContainerComponent` with event-driven `FormFieldEditCoordinator` + `BaseEntity` listeners and an edit-mode-only `runOutsideAngular` fallback; normalize UUID case comparison and sequence-guard async FK name lookups in `MjFormFieldComponent`.
  - `@memberjunction/ng-entity-viewer`: defer `RecycleBinChipComponent` deleted-record count queries via `IntersectionObserver` until the chip enters the viewport and project only `Fields: ['RecordID']` with `SkipTotalRowCount: true`.
  - `@memberjunction/ng-explorer-core`: detach `ChangeDetectorRef` for hidden/stacked tabs, off-DOM cached components, and inactive dual-region layouts while keeping active and visible side-by-side Golden Layout split-pane tabs live.
- Updated dependencies [13a71da]
- Updated dependencies [d4350c0]
- Updated dependencies [ae69eec]
- Updated dependencies [a1d83dc]
- Updated dependencies [49731ee]
- Updated dependencies [b5c4a3c]
- Updated dependencies [2f64a46]
- Updated dependencies [e5a392f]
- Updated dependencies [5c0fba9]
- Updated dependencies [2006748]
- Updated dependencies [7a3333e]
- Updated dependencies [0f4d357]
- Updated dependencies [1351528]
- Updated dependencies [236ecf3]
- Updated dependencies [3abebb3]
- Updated dependencies [4ba5642]
- Updated dependencies [44b885a]
- Updated dependencies [e768fd4]
- Updated dependencies [e912249]
- Updated dependencies [484447a]
- Updated dependencies [eaba2bc]
- Updated dependencies [acd082e]
- Updated dependencies [e73f729]
- Updated dependencies [7b84db6]
- Updated dependencies [8c2b0d0]
- Updated dependencies [c5a5197]
- Updated dependencies [8c2b0d0]
- Updated dependencies [0fdcb51]
- Updated dependencies [92a4d65]
- Updated dependencies [880a114]
- Updated dependencies [fa811cc]
- Updated dependencies [bc39181]
- Updated dependencies [09cdf29]
- Updated dependencies [12f453f]
- Updated dependencies [c67470e]
- Updated dependencies [3bd3bad]
- Updated dependencies [bdf2257]
- Updated dependencies [dfa6a4a]
- Updated dependencies [1f24d8a]
- Updated dependencies [c51c6f3]
- Updated dependencies [35bffba]
- Updated dependencies [86326f2]
- Updated dependencies [9532ed3]
- Updated dependencies [a9e640a]
- Updated dependencies [46173bd]
- Updated dependencies [7a6d72d]
- Updated dependencies [27184ba]
- Updated dependencies [4262206]
- Updated dependencies [f53f828]
- Updated dependencies [de2bf2e]
- Updated dependencies [346a8d6]
- Updated dependencies [2b4969f]
- Updated dependencies [dc30912]
- Updated dependencies [116cb9a]
- Updated dependencies [1864853]
- Updated dependencies [0bad3a4]
- Updated dependencies [d1bf1c9]
- Updated dependencies [c17c7be]
- Updated dependencies [aa429c9]
- Updated dependencies [0af123e]
- Updated dependencies [cdcbfd1]
- Updated dependencies [b0b89c9]
- Updated dependencies [05100bd]
- Updated dependencies [fff3a52]
- Updated dependencies [f5ccd44]
- Updated dependencies [38ca94f]
- Updated dependencies [6ea73e6]
- Updated dependencies [4f15ace]
- Updated dependencies [7ad8b8a]
- Updated dependencies [7231715]
- Updated dependencies [9066253]
- Updated dependencies [e781aec]
- Updated dependencies [1197598]
- Updated dependencies [44f7869]
- Updated dependencies [ce32cbf]
- Updated dependencies [64cc6f4]
- Updated dependencies [7747b73]
- Updated dependencies [3e9d745]
- Updated dependencies [687393c]
  - @memberjunction/feature-pipelines@6.3.0-edge.1
  - @memberjunction/actions-base@6.3.0-edge.1
  - @memberjunction/communication-types@6.3.0-edge.1
  - @memberjunction/ai-core-plus@6.3.0-edge.1
  - @memberjunction/core@6.3.0-edge.1
  - @memberjunction/core-entities@6.3.0-edge.1
  - @memberjunction/ng-core-entity-forms@6.3.0-edge.1
  - @memberjunction/ng-dashboards@6.3.0-edge.1
  - @memberjunction/ai-engine-base@6.3.0-edge.1
  - @memberjunction/ng-artifacts@6.3.0-edge.1
  - @memberjunction/ng-auth-services@6.3.0-edge.1
  - @memberjunction/ng-conversations@6.3.0-edge.1
  - @memberjunction/ng-explorer-core@6.3.0-edge.1
  - @memberjunction/ng-shared@6.3.0-edge.1
  - @memberjunction/ng-base-forms@6.3.0-edge.1
  - @memberjunction/ai-realtime-client@6.3.0-edge.1
  - @memberjunction/ai-vectors-memory@6.3.0-edge.1
  - @memberjunction/graphql-dataprovider@6.3.0-edge.1
  - @memberjunction/ng-dashboard-viewer@6.3.0-edge.1
  - @memberjunction/ng-file-storage@6.3.0-edge.1
  - @memberjunction/ng-entity-viewer@6.3.0-edge.1
  - @memberjunction/ng-explorer-settings@6.3.0-edge.1
  - @memberjunction/ng-shared-generic@6.3.0-edge.1
  - @memberjunction/entity-communications-base@6.3.0-edge.1
  - @memberjunction/tag-engine-base@6.3.0-edge.1
  - @memberjunction/ng-clustering@6.3.0-edge.1
  - @memberjunction/ng-entity-action-ux@6.3.0-edge.1
  - @memberjunction/rubrics-base@6.3.0-edge.1

## 6.3.0-edge.0

### Minor Changes

- 9eb002d: Record unique keys as column sets and narrow `EntityField.IsUnique` (#4536). A new `EntityUniqueKey` table, kept in step with the catalog by CodeGen, holds every unique index or constraint as its key columns in order; `EntityInfo.UniqueKeySets` and `EntityInfo.IsUniqueFieldSet` expose them. `IsUnique` is now set only when a column alone is the key of an unfiltered unique index or is the sole primary key column; composite members, INCLUDE columns, filtered or partial indexes and composite primary key columns no longer count. Record cloning reads the key sets for collision checks, unique foreign keys and renames.
- 1dd1af1: Add declarative entity lifecycle policies (`EntityLifecyclePolicyEngine` + `ServerOperationScopeManager` with state machines, per-state field-freeze rules, post-create immutability, and `'Standard' | 'AppendOnly' | 'ServerOperationOnly'` write authority), concurrency-safe scoped document auto-numbering (`DocumentNumberingEngine` + `DocumentSequenceCounter` table), batch/transaction-memoized cross-entity policies (`CrossEntityPolicyEngine` + `PreDelete` data hooks), and typed cross-app capabilities (`AppCapabilityRegistry` / `@RegisterAppCapability`).
- 18bb8fa: Add Work Bus & Software Factory MJ Core layers: generalized always-on agent policies, inter-agent requests, and coalesced workstream wake scheduling (`TriggerWakeForWorkstream` + `Trigger Agent Wake`), action-level RLS/FLS enforcement, declarative `SubtypeSelector` extensions (`AutoEnsureOnSave`, `OnSubtypeChange: 'Refuse' | 'Replace'`, `Driver`, `UIDriver`, `FoldIntoForm`, `EntitySubtypeDriverBase`, `<mj-folded-subtype-section>`), `MJ: Conversation Types`, `MJ: Comments` (IS-A `Conversation`), `MJ: Comment Types`, and `MJ: Field Suggestions` (IS-A `Comment`) with server-side accept/reject/supersede drivers, `PostSave` hooks, RLS/FLS anchored-view filtering, and generated-form Notes & Suggestions UI.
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

- Updated dependencies [62eca59]
- Updated dependencies [4d2c52d]
- Updated dependencies [7ed32af]
- Updated dependencies [567d7b9]
- Updated dependencies [c07f654]
- Updated dependencies [9ec4dce]
- Updated dependencies [0d484c2]
- Updated dependencies [03bb8b6]
- Updated dependencies [a01e840]
- Updated dependencies [6555a44]
- Updated dependencies [3c4de2b]
- Updated dependencies [a0079ce]
- Updated dependencies [0ebebfe]
- Updated dependencies [1b282a0]
- Updated dependencies [9eb002d]
- Updated dependencies [1dd1af1]
- Updated dependencies [87ac205]
- Updated dependencies [18bb8fa]
- Updated dependencies [6049806]
- Updated dependencies [63636e0]
- Updated dependencies [abb285b]
- Updated dependencies [5ac8ab8]
- Updated dependencies [4884a47]
- Updated dependencies [5c3d369]
- Updated dependencies
- Updated dependencies [b2789ee]
- Updated dependencies [31cc053]
- Updated dependencies [eb5905c]
- Updated dependencies [2641e47]
- Updated dependencies [b332459]
- Updated dependencies [86c0b35]
- Updated dependencies [100b9c2]
- Updated dependencies [6bd8271]
- Updated dependencies [6fd9fb7]
- Updated dependencies [cfc2fad]
- Updated dependencies [70b5e38]
- Updated dependencies [755b210]
- Updated dependencies [7eff627]
- Updated dependencies [b5df80e]
- Updated dependencies [28cec7d]
- Updated dependencies [b9fda3f]
- Updated dependencies [b68d388]
- Updated dependencies [8230d04]
- Updated dependencies [8c3c8a4]
- Updated dependencies [fbbc06a]
- Updated dependencies [2b349b9]
- Updated dependencies [d87bb40]
- Updated dependencies [c889b72]
- Updated dependencies [36ddd08]
  - @memberjunction/core@6.3.0-edge.0
  - @memberjunction/core-entities@6.3.0-edge.0
  - @memberjunction/ng-artifacts@6.3.0-edge.0
  - @memberjunction/ng-base-forms@6.3.0-edge.0
  - @memberjunction/ng-conversations@6.3.0-edge.0
  - @memberjunction/ng-core-entity-forms@6.3.0-edge.0
  - @memberjunction/ng-dashboards@6.3.0-edge.0
  - @memberjunction/ng-explorer-core@6.3.0-edge.0
  - @memberjunction/ng-file-storage@6.3.0-edge.0
  - @memberjunction/graphql-dataprovider@6.3.0-edge.0
  - @memberjunction/ai-core-plus@6.3.0-edge.0
  - @memberjunction/ng-entity-viewer@6.3.0-edge.0
  - @memberjunction/ng-explorer-settings@6.3.0-edge.0
  - @memberjunction/ng-shared@6.3.0-edge.0
  - @memberjunction/feature-pipelines@6.3.0-edge.0
  - @memberjunction/ai-engine-base@6.3.0-edge.0
  - @memberjunction/ai-realtime-client@6.3.0-edge.0
  - @memberjunction/tag-engine-base@6.3.0-edge.0
  - @memberjunction/ai-vectors-memory@6.3.0-edge.0
  - @memberjunction/actions-base@6.3.0-edge.0
  - @memberjunction/ng-auth-services@6.3.0-edge.0
  - @memberjunction/ng-clustering@6.3.0-edge.0
  - @memberjunction/ng-dashboard-viewer@6.3.0-edge.0
  - @memberjunction/ng-entity-action-ux@6.3.0-edge.0
  - @memberjunction/communication-types@6.3.0-edge.0
  - @memberjunction/entity-communications-base@6.3.0-edge.0
  - @memberjunction/rubrics-base@6.3.0-edge.0

## 6.2.0

### Minor Changes

- d43d86e: Schema for bound data access, approvals and calendar links (plan: `plans/bound-data-access-and-calendars.md`). `MJ: AI Agent Runs.BoundActionParams` stores a run's bound action parameters. `MJ: Query Parameters.IsServerSet` marks a parameter only server code may set. `MJ: User Views.Properties` holds a view's declared, typed inputs (JSONType `IUserViewProperty`). Queries, user views, dashboards and components gain an approval bound to a fingerprint of the approved definition (`ApprovedFingerprint`, `ApprovedByUserID`, `ApprovedAt`, `ApprovalComments`; `ApprovalStatus` on all but queries, which keep `Status`). New entities `MJ: Calendar Event Links` and `MJ: Calendar Sync States`. Additive only; nothing uses the new columns until the features that read them are built.
- 7384dd6: Conversation forks: a conversation is Main (the messages with no branch) plus forks (`MJ: Conversation Branches`). A fork starts at a message and shows as a chip under it (kind icon, up to three avatars, message count, name, last activity); it opens as a full view where the inherited history sits faded behind a dashed rail, up to a fork marker, and the fork's own messages behind a solid rail. "Fork from here" on one of your own messages opens a new fork that replaces that message at once (it starts from the message before it, the composer starts with the message's text, the fork is created on the first send and named from that message, and leaving without sending creates nothing), Edit ("Save as fork"; the original message stays) and Regenerate (the first answer stays) each start a fork. A Forks button lists every fork, nested under its parent, with All and Mine filters. Everyone who can see a conversation sees its forks and who started each one. What a person is looking at is per person and in memory; nothing about the view is stored on the conversation, and changing the view ends an active voice session.
  - New entity `MJ: Conversation Branches` with `Kind` (Fork, Edit, Regenerate; default Fork), `SourceDetailID` and `UserID`; new columns `ConversationDetail.BranchID` and `ConversationDetail.ReplacedAt` (migration, so `minor`).
  - New authorization `Conversations: Fork`, granted to the UI role. The server refuses to create a fork for a person without it; deny it to a role to turn forking off for that role's members. Each person can also switch forking off in My Profile ("Fork when I edit or regenerate"; user setting `mj.conversations.forking.v1`).
  - When forking is off for a person, Edit and Regenerate change the latest turn in place: Regenerate (latest answer) and "Save and resend" (latest user message) hide the current answer and run the agent again; earlier user messages can still be edited ("Save", shown as edited). A replaced answer keeps its row (`ReplacedAt` and `HiddenToUser` set) and is left out of the chat, export, pins, the mobile transcript, rubric subjects, the returning-visitor recap and every agent context read (`ConversationEngine.LiveRowsFilter` and `IsReplacedRow`). A turn a fork depends on is not changed in place.
  - Every writer sets `BranchID` itself (null is Main): the composer and its agent turns, `AgentRunner`, the task-graph deliverer, an agent request resumed from the Agent Requests dashboard or API (the fork of the message that started the run) and realtime transcripts (a voice session's fork is fixed when it starts). The server no longer stamps it and refuses a `BranchID` that names a fork of another conversation.
  - A fork that still has its own messages or child forks cannot be deleted on its own (its messages would move into Main); deleting the conversation deletes its forks and messages.
  - `ConversationEngine` gains `CreateFork`, `ForkPointFrom`, `EditForkPoint`, `RegenerateForkPoint`, `SourceRowsFilter`, `BuildForkSummaries`, `LoadForkSummaries`, `ForkDisplayName`, `LiveRowsFilter` and `IsReplacedRow`.
  - **Removed public Angular API** (the ParentID-based thread panel; a host app that binds any of these must drop the binding): `ConversationChatAreaComponent`'s `ThreadId` input and `ThreadOpened`/`ThreadClosed` outputs; the `ThreadPanelComponent` export; `ConversationWorkspaceComponent`'s `OpenThread`, `CloseThread` and `SelectedThreadId`; `ChatConversationsResource`'s `SelectedThreadId`, `OnThreadOpened` and `OnThreadClosed`; `MessageListComponent`'s `ReplyInThread` and `ViewThread` outputs. Their deprecated camelCase aliases (`threadId`, `threadOpened`, `threadClosed`, `openThread`, `closeThread`, `selectedThreadId`, `onThreadOpened`, `onThreadClosed`, `replyInThread`, `viewThread`) are removed with them.

  Message-anchored scope: every reader of one conversation reads one path through `ConversationScope` (`LoadScope`, `TrunkScope`, `ScopeFilter`, `ScopeSubquery`, `IsInScope`, `FilterToScope`, `ArtifactVersionScopeFilter`): the open view in the chat (window, pins, artifacts, agent polling, export, voice start), and Main for the mobile app, the realtime widget, meeting transcripts, the conversation overview, rubric subjects and the returning-visitor recap. Artifact history is path-aware: the viewer takes a `Scope` input and lists only the versions a message on the path links (any direction) or that no message links, labels a gap as `v4 · from v2`, and falls back to the newest visible version with a notice. Search results carry the fork of each hit; opening one opens that fork, or Main. Skip requests carry `conversationBranchID` from the reply's fork, so Skip Brain keeps one mirror record per path.

- 6dc3aa9: feat(explorer): Dashboards is its own application

  Dashboards move out of Data Explorer into a first-class Dashboards app, and Home, the command palette and recents reach them directly. There is no schema change: the new application is metadata, shipped in the release's metadata sync.
  - **Dashboards app** (`metadata/applications/.dashboards-application.json`: App Switcher navigation, default for new users) with two pages. **Library**, the default page, lists every dashboard the user can see in one flat list: favorites first, then the dashboards the user opened last, then the rest by last update. Its rail has the Library filters (All dashboards, My dashboards, Shared with me, Favorites, Recently opened) and the category tree with an Uncategorized list; a category shows as a folder. A card shows the dashboard's screenshot (else a miniature of its layout, and "Not set up yet" for a dashboard with no parts), its owner ("You", else the owner's name), a Shared marker, its category and its last update, and a star that adds or removes a favorite. **Categories** shows the category tree with counts, creates categories, and deletes empty ones that the user owns after a confirm. New dashboard asks for a name first, and Cancel creates nothing. Existing users get the app once, automatically, the next time Home loads; a user who later removes it keeps it removed. `@memberjunction/ng-bootstrap` registers the new Categories page class.
  - **Data Explorer** keeps Data and Queries. A dismissible banner on the Data tab points to the Dashboards app (`DataExplorerDashboardComponent` adds `ShowDashboardsMovedBanner`, `DismissDashboardsMovedBanner()` and `OpenDashboardsApp()`). For a user who has the Dashboards app, a link to Data Explorer's old Dashboards page (`/app/data-explorer/Dashboards`, query params kept) and an old Home pin to that page open the Library, and a saved workspace tab of that page becomes a Library tab (or gives way to an open Library tab) when the workspace loads or the user's apps change.
  - **A dashboard opens in a workspace tab**, titled with the dashboard's name. Like any link, it replaces the current preview tab, so Back returns to the page it replaced (for example Home, a Dashboards app page or another dashboard) and Forward shows the dashboard again; Shift-click opens it in a separate tab, and so does a Ctrl or Cmd click on the Library list. A dashboard opened from a Dashboards app page is a tab of that app, so the app's header and pages stay in view; one opened from anywhere else (the command palette, recents, Home's Quick Access, a pinned Code dashboard) is a tab of Home. A new dashboard, and a card's Edit action, open the dashboard in edit mode.
  - **Viewing and editing a dashboard.** The dashboard tab and Home show a Config dashboard in one editor. Its header shows the name and description, a Shared marker and the Favorite star; in the tab it also has the AI assistant toggle, a Share button and an Add to menu (Pin card, Share). Edit enters edit mode: name and description fields, an Editing badge, and Add part, Save and Cancel. Parts are MJ-styled tabs in tab groups, with a menu for the tabs that do not fit. In edit mode each tab group's header has Edit part and Remove for its active part, and a tab can be dragged to an edge to put parts side by side; in view mode tabs do not move. Add part and Edit part open one part dialog: the part type tiles, the type's source settings, a title that defaults to the source's name, and for a query its parameter controls and a refresh interval of 30, 60, 300 or 600 seconds; Edit part cannot change a part's type. Remove asks first and says that the view, query, artifact or page itself is kept. An empty dashboard offers Add part, also in view mode, to a user who can edit it. Save stores the changes and Cancel discards them. A dashboard that is not being edited reloads when it is saved elsewhere, Edit starts from the latest saved layout, and Save asks first when the dashboard was saved elsewhere after the edit began. Each Save also stores a small screenshot of the dashboard in `MJ: Dashboards.Thumbnail`, for the dashboard cards.
  - **Home** stays a launcher: a greeting, Pinned and My applications. The Pinned header has Add Pin, a **Dashboards** switcher (`mj-home-dashboard-switcher`, internal to `CoreDashboardsModule`) and Edit. The switcher filters the pinned Config dashboards and offers Home, New dashboard and Manage pins; its `HeadingLevel` input (`1`, `2` or `null`) puts the trigger of its title look, not its menu, in an `h1` or `h2`, and Home's dashboard view uses `1`. A pinned Config dashboard opens full size inside Home (`?dashboard=<id>`, so links, Back and Forward work) in the same editor, with a breadcrumb and the switcher as its title: the user edits it in place, Open in Dashboards opens it in the Dashboards app, and leaving it with unsaved changes asks first. Quick Access is hidden while a dashboard shows. New dashboard asks for a name, pins the new dashboard and opens it in Home in edit mode. A dashboard pin shows its dashboard's name, and renaming the pin renames the dashboard for a user who can edit it; other pins keep their own names. Pin cards show an icon tile for every pin except Action pins, app cards drop their nav chips, and the pin options menu works from the keyboard. The Pinned section collapses, and Home remembers the choice for each user (`HomeApp.PinnedCollapsed`).
  - **`mj-accordion-panel`** (`@memberjunction/ng-ui-components`): `Bare` now also drops the body fill and the row hover fill; on a device that can hover, pointing at the title or chevron gives both the brand color. A new `HeadingLevel` input wraps the toggle in a heading. Fix: the toggle's keyboard focus ring is drawn inside the header, so the panel no longer clips it; on a brand-colored header (the `primary` Variant, and the open sections of the Queries and Templates forms in `@memberjunction/ng-core-entity-forms`) the ring uses the inverse text color.
  - **The command palette** lists matching dashboards (by name, description or category) in a Dashboards group; Enter opens the dashboard in place of the preview tab (Shift-click on a row opens a separate tab). `OmnibarNavPayload` (`@memberjunction/ng-explorer-core`) gains a `dashboard` kind.
  - **Recents include dashboards.** Opening one logs `MJ: Dashboards` access, and `RecentAccessService` maps prefixed entity names with the new `ResourceTypeForEntity` and its `RecentResourceType` type (`@memberjunction/ng-shared-generic`).
  - **`mj-dashboard-browser`** (`@memberjunction/ng-dashboard-viewer`) gains `[FlatMode]`: one flat list of every dashboard it is given, with no folder scoping. Outside selection mode, a Shift, Ctrl or Cmd click on a dashboard now opens it with `OpenInNewTab: true` instead of selecting it; in selection mode those clicks still select, and a Shift range starts from the last dashboard clicked in selection mode. Its cards are the new `mj-dashboard-card`, filled by the new inputs `FavoriteIds`, `ShowFavorites` and `OwnerLabels`; `FlatEmptyIcon`, `FlatEmptyTitle`, `FlatEmptyMessage` and `FlatEmptyWelcome` set the empty state of a flat list, and the new `DashboardFavoriteToggle` output (`DashboardFavoriteToggleEvent`) reports a star click. Its template uses the new public members `IsFavorite()`, `OnToggleFavorite()`, `OwnerLabel()`, `CardCategoryPath()` and `ShowWelcome`. Delete, from a card, a list row or the selection toolbar, asks first through the shared `MJConfirmService` and then emits `DashboardDelete`, so the host does not ask again. `OnDeleteDashboard()` and `OnDeleteSelected()` return a `Promise`, `OnEditDashboard()` and `OnDeleteDashboard()` take the click event as an optional argument, and `ShowDeleteConfirm`, `DashboardsPendingDelete`, `ConfirmDelete()` and `CloseDeleteConfirm()` are removed. The constructor takes `MJConfirmService` (root-provided), so a subclass or a direct `new` must pass it.
  - **`mj-dashboard-card`** (`DashboardCardComponent`, `@memberjunction/ng-dashboard-viewer`) is one dashboard as a presentational card, with `DashboardCardClickEvent` and the helpers `IsDashboardNotSetUp()`, `FormatDashboardDate()` and `DashboardCategoryPath()`. The package also adds `mj-dashboard-layout-preview`, a miniature of a dashboard's saved panel layout: `DashboardLayoutPreviewComponent`, `DashboardLayoutPreviewNodeComponent`, and `BuildDashboardLayoutPreview()` with its types `DashboardLayoutPreviewNode`, `DashboardLayoutPreviewGroup` and `DashboardLayoutPreviewPanel`.
  - **`mj-dashboard-viewer`** (`@memberjunction/ng-dashboard-viewer`) gains `HasNewerSavedLayout()`, `ReloadFromSaved()` and `UseSavedCopy()`: they compare with and show the dashboard's saved layout, and take a new copy of the dashboard without rebuilding. A new `CanEdit` input offers Add part on an empty dashboard in view mode. In edit mode, the Edit part and Remove buttons of each tab group ask the host through `PanelInteraction` (`configure-part-requested`, `remove-part-requested`), and the remove request carries `partTypeName`; edit mode draws no title bar above each part. `RemovePartConfirmOptions()` builds the Remove part confirm for `MJConfirmService.ConfirmDelete`. `GoldenLayoutWrapperService.OnStackAction` emits a `StackActionEvent` (a `StackAction`, `'edit'` or `'remove'`, and the active part's `PanelId`) in edit mode. The wrapper writes `DASHBOARD_STACK_HEADER_HEIGHT` (44) and `DASHBOARD_TAB_CONTROL_OFFSET` (78) into every layout it loads, so the layouts it saves carry them. Tabs can be dragged only in edit mode, and the keyboard reaches each tab (a tab list with `aria-selected`).
  - **Part and name dialogs** (`@memberjunction/ng-dashboard-viewer`): `DashboardPartDialogComponent` (`mj-dashboard-part-dialog`, with `DashboardPartDialogMode`, `DashboardPartDialogResult` and `QUERY_REFRESH_SECONDS`) adds or edits a part in one `mj-dialog`, and the new `BaseConfigPanel.ShowCommonFields` input (default `true`) lets it hide a settings panel's own title and query fields. The standalone `DashboardNameDialogComponent` (`mj-dashboard-name-dialog`, with `DASHBOARD_NAME_MAX_LENGTH`) asks for a new dashboard's name and stays open while the host creates it.
  - **Deprecated in `@memberjunction/ng-dashboard-viewer`** (still exported and working): `AddPanelDialogComponent` and `EditPartDialogComponent` (use `DashboardPartDialogComponent`); `AddPanelResult`, now a type alias of `DashboardPartDialogResult`, and `EditPartDialogResult`, now `DashboardPartDialogResult` without `PartType`; and `ConfirmDialogComponent` and `ConfirmDialogType` (use `MJConfirmService`, `MJConfirmDialogComponent` and `MJConfirmDialogType` from `@memberjunction/ng-ui-components`). The dashboard tab's two Dashboard Studio confirms still render `ConfirmDialogComponent`.
  - **`mj-dashboard-editor`** (`DashboardEditorComponent`, `@memberjunction/ng-dashboards`, declared and exported by `CoreDashboardsModule`) is that editor. A host sets `DashboardId` (and optionally `TitleTemplate`, `ShowOpenInDashboards`, `ShowFavorite`, `BodyStyle` and `StartInEditMode`, two-way with `StartInEditModeChange`), puts its own buttons in the `[headerTools]` and `[viewActions]` slots, and handles `Loaded`, `LoadFailed`, `EditingChange`, `Saved`, `NameChanged`, `ConfigChanged`, `ReloadedFromSaved`, `FavoriteChange`, `NavigationRequested` and `OpenInDashboardsRequested`. A host can read the state `Dashboard`, `Viewer`, `BodyElement`, `IsEditing`, `IsSaving`, `EditingName`, `EditingDescription`, `Permissions`, `CanEdit`, `PartTypes`, `IsSharedWithUser`, `IsFavorite`, `HasUnsavedChanges`, `PartDialogMode`, `EditPartPanel` and `IsFill`, and call `EnterEditMode()`, `ToggleEditMode()`, `CancelEdit()`, `SaveDashboard()`, `Save()`, `ToggleFavorite()`, `RefreshPermissions()`, `OpenAddPartDialog()`, `OnPartDialogSaved()`, `ClosePartDialog()` and `OnNameBlur()`. The package also exports `DashboardViewerFactory` (`Create()`), `DashboardEditorBodyStyle`, `DashboardEditorLoadError`, `DashboardSaveOverrides`, `DashboardEditorTitleContext` and `DASHBOARD_SAVE_IN_PROGRESS`.
  - **More in `@memberjunction/ng-dashboards`:** `DashboardsCategoriesResourceComponent` (the Categories page, with `LoadDashboardsCategoriesResource()`) and the Dashboards app helpers `DASHBOARDS_APP_NAME`, `DASHBOARDS_LIBRARY_NAV_ITEM`, `FindDashboardsApp()`, `DashboardsAppOpenOptions()`, `DashboardNameMaxLength()`, `CreateBlankDashboard(md, name, categoryId?)`, `AutoInstallDashboardsApp()` and `EnsureDashboardsApp()`.
  - **`DashboardBrowserResourceComponent`** (`@memberjunction/ng-dashboards`) is the Library page; its tab is titled Library. It adds `LibraryFilter`, `LibraryCounts`, `VisibleDashboards`, `IsFlatView`, `EmptyState`, `FavoriteIds`, `OwnerLabels` and `OnDashboardFavoriteToggle()`; the rail's `RailSections`, `RailActiveId`, `RailCollapsed`, `RailExpandedIds`, `OnRailItemClicked()`, `OnRailItemToggled()` and `OnRailCollapsedChange()`; and the name dialog's `ShowNewDashboardDialog`, `IsCreatingDashboard`, `NewDashboardNameMaxLength`, `OpenNewDashboardDialog()`, `OnNewDashboardNamed()` and `OnNewDashboardCancelled()`. `CreateDashboard()` and `createDashboard()` are deprecated: they open the name dialog and no longer create a dashboard themselves. The Library no longer shows or edits a dashboard itself (a click opens the dashboard's tab), so these members and their camelCase aliases are removed: the in-page viewer (`Mode`, `SelectedDashboard`, `DashboardViewer`, `SelectedDashboardPermissions`, `OpenDashboard()`, `EditDashboard()`, `BackToList()`, `OnNavigationRequested()`, `OnPanelInteraction()`, `OnBreadcrumbNavigate()`), edit mode (`ToggleEditMode()`, `SaveDashboard()`, `CancelEdit()`, `EditingName`, `EditingDescription`, `OnNameBlur()`), the add part dialog (`OpenAddPartDialog()`, `ShowAddPanelDialog`, `OnPanelAdded()`, `OnAddPanelCancelled()`), the part settings dialog (`ShowConfigDialog`, `ConfigDialogPanel`, `ConfigDialogPartType`, `ConfigDialogClass`, `OpenConfigDialog()`, `OnConfigDialogSaved()`, `OnConfigDialogCancelled()`), the remove confirm (`ShowConfirmDialog`, `ConfirmPanelId`, `ConfirmPanelTitle`, `OpenRemoveConfirmDialog()`, `OnRemoveConfirmed()`, `OnRemoveCancelled()`) and the share dialog (`ShowShareDialog`, `OpenShareDialog()`, `CloseShareDialog()`, `OnShareDialogResult()`). `openInNewTab()` is removed too.
  - **`HomeDashboardComponent`** (`@memberjunction/ng-dashboards`) adds the methods `OpenDashboardInHome()`, `GoHome()`, `OnSwitcherPick()`, `ManagePins()`, `OpenNewDashboardDialog()`, `OnNewDashboardNamed()`, `OnNewDashboardCancelled()`, `OpenDashboardInDashboardsApp()`, `PinName()`, `OnPinNameEnter()`, `OnPinMenuKeydown()`, `OnPinnedExpandedChange()`, `OnDashboardNavigationRequested()`, `OnDashboardEditingChange()`, `OnDashboardSaved()`, `OnDashboardViewLoaded()` and `OnDashboardViewLoadFailed()`, and the state `CurrentDashboard`, `CurrentDashboardId`, `CurrentDashboardName`, `DashboardStartsInEditMode`, `IsDashboardEditing`, `PinnedDashboards`, `PinnedExpanded`, `ShowOverview` (false while a dashboard shows), `ShowDashboardView`, `ShowQuickAccess`, `ShowNewDashboardDialog`, `IsCreatingDashboard`, `NewDashboardNameMaxLength`, `PinSections`, `GreetingName`, `PinMenuGroupLabelId` and `PinMenuMaxHeight`. Its `IsEditing()` is true while that dashboard is being edited, and `CurrentUser` has an optional `FirstName`.
  - **`DashboardResource`** (`@memberjunction/ng-explorer-core`, the dashboard tab) shows a Config dashboard in `mj-dashboard-editor`. It adds `ConfigDashboardId`, `CanShare`, `IsPinnedToHome` and `PinToHome()`, and the editor event handlers `OnEditorLoaded()`, `OnEditorLoadFailed()`, `OnEditorEditingChange()`, `OnEditorNameChanged()`, `OnEditorConfigChanged()`, `OnEditorReloaded()`, `OnEditorFavoriteChange()` and `OnEditorNavigationRequested()`. `ToggleEditMode()`, `CancelEdit()`, `SaveDashboard()`, `OpenAddPartDialog()`, `EditingName`, `EditingDescription` and `DashboardPermissions`, and their camelCase aliases, are deprecated and call the editor. `ConfigDashboard`, `IsEditMode` and `DashboardPermissions` are read-only, and the `configDashboard`, `isEditMode` and `dashboardPermissions` setters are removed, so a subclass that writes them no longer compiles. Before a dashboard loads, `DashboardPermissions` allows nothing.
  - **New in `@memberjunction/ng-shared`:** `DashboardFavoritesService` (dashboard favorites in `MJ: User Favorites`, with `IsDashboardEntity()` and `DashboardFavoriteIds()`); `BuildDashboardPinInput()` and `DASHBOARD_PIN_RESOURCE_TYPE`, the Home pin that the dashboard tab and Home store for a dashboard; and `MOVED_NAV_ITEMS` with `MovedNavItem`, `FindMovedNavItem()`, `FindMovedNavItemApp()`, `ResolveMovedNavItem()`, `MovedNavItemApp` and `ResolvedMovedNavItem`. `NavigationService.SwitchToApp` opens a moved nav item in its new app, and the new `NavigationService.RetargetMovedNavItemTabs()` and `WatchMovedNavItemTabs()` move the saved tabs of a moved nav item. `HomeAppPinService` matches a dashboard pin by its `dashboardId` or `recordId`, in any letter case, and `CaptureThumbnail()` takes an optional timeout.
  - **`NavigationService.OpenDashboard` options** (`DashboardNavigationOptions`, `@memberjunction/ng-shared`): `applicationId` names the application the dashboard's tab belongs to (default: Home), and `openInEditMode` opens the dashboard in edit mode on the usual tab path (no forced new tab): the tab it opens in (the replaced preview tab, or a new tab) starts in edit mode, and a tab already open for the dashboard is focused and enters edit mode. The tab's component is also told through `DashboardEditModeRequested$`. The tab takes the request once with `TakeDashboardEditModeRequest(tabId, dashboardId, applicationId)`; the application check keeps a cached component of the same dashboard from another application's tab from taking it.
  - **Agent context:** the Library, the Categories page, the dashboard tab and Home report their state to the agent. The Library reports its filter with per-filter counts (`LibraryCounts`) and the dashboards opened last (`RecentlyOpenedNames`), and Categories opens a category in the Library (`OpenCategoryInLibrary`). Home reports its view (`HomeView`: Overview or Dashboard), the dashboard it shows (`CurrentDashboardName`, `CurrentDashboardID`, `IsEditingDashboard`) and the pinned dashboards the switcher lists (`PinnedDashboardNames`, plus `PinnedDashboardNameCount` when the list is capped). Home's new `SwitchHomeDashboard` tool shows a pinned dashboard by name or id, or the overview for "Home", and asks the user first when the open dashboard has unsaved changes; `OpenPin` opens a pinned Config dashboard inside Home and leaves pin edit mode. The tools of the Library, Categories and Home read, search, filter or navigate; none creates, renames, edits, shares or deletes a dashboard or a category. The dashboard tab reports the open dashboard; its read tools read it, and its Dashboard Studio tools ask the user before a save or a pin.
  - **Fix: saving a dashboard no longer reloads its tab in a loop.** The save froze the page, because each tab reload started the next one. The dashboard tab now reports a save as the dashboard's new name (the tab keeps its dashboard id and takes the saved name as its title), not as a record save, which rewrote the component's record id to `ID|<uuid>`. The tab container's reload check also accepts that form: the new `TabContainerComponent.IsSameRecordId` treats a single-field URL segment and its bare value as the same record. The loop was already on `next`.
  - **Fix: `mj-dashboard-viewer` (`@memberjunction/ng-dashboard-viewer`) fills its box in a scaled host.** The viewer sizes Golden Layout to the layout container's layout size (`offsetWidth` / `offsetHeight`, which Golden Layout also reads when it resizes with the container), not its on-screen size, so a dashboard shown scaled (with CSS `zoom` or a transform) no longer lays out at the scaled size and leaves an empty band.
  - **Fix: the panels of a dashboard in a tab no longer grow from zero height after Edit or Save.** The shell's stack animation now applies only to the shell's own layouts.
  - **Fix: a dashboard loaded into DashboardEngine's cache (or any `MJ: Dashboards` object built with `GetEntityObject()` then `LoadFromData()`) now has the loaded values as its old values.** Before, its `UIConfigDetails` and `UserID` kept the defaults of a new dashboard. That made a clean dashboard look changed and made `Revert()` put back the defaults.

- 59e32e0: Add Diagnostic Bundles: scoped diagnostic sessions that capture server logs, SQL and traces and client logs, network, telemetry and breadcrumbs; a two-stage scrubber; the `.mjdiag` archive format with structural verification; X25519 + AES-256-GCM envelope encryption; an MJAPI intake endpoint with quarantine-then-promote storage; automated findings; and CLI and Explorer surfaces. Adds the diagnostic session, chunk and bundle tables and their metadata. Adds the `MJ: Diagnostic Sender Registrations` table: a sender enrols once with a one-time registration code, then signs every intake request with `MJDiag-Ed25519`, so the intake endpoint reads no API key. Adds the `Diagnostics.IssueSenderRegistrationCode` and `Diagnostics.EnrolSender` remote operations and the `Diagnostics Sender Key` and `Diagnostics Intake Key` credential types. Adds `SanitizeForLog` to `@memberjunction/global`. `BaseServerMiddleware.Initialize` and `ConfigureExpressApp` now receive an optional `ServerMiddlewareContext` that carries the server's `ApiRoute` builder. The Slack messaging extension and the component-registry auth example log request values on one line. `Diagnostics.RevokeSender` and `Diagnostics.ReactivateSender` revoke and reactivate a sender; a direct save of a sender registration needs `Diagnostics: Manage Intake` and cannot change its status, key, code or timestamp fields. The `MJ: Diagnostic Sender Registrations` form has **Revoke** and **Reactivate** toolbar buttons that call these operations. `FormToolbarActionLifecycleContext` in `@memberjunction/ng-base-forms` gains an optional `Injector` (the form container's injector), so a toolbar action can resolve Angular services such as `MJConfirmService`. `BaseFormComponent.RefreshRecord` accepts an optional `{ ShowSuccessNotification: false }` that skips the "Record refreshed" notification. The intake routes and `POST /enroll` answer 503 when the registration lookup fails. Adds the `Diagnostics.External.AllowUnscrubbedSend` setting: a bundle sent to an external collector must be built with literal scrubbing unless it is `true`. `Diagnostics.GetMySessionStatus` returns `CaptureEnabled` and `RequireLiteralScrubbing`. Diagnostics access comes only from the `Diagnostics: *` authorizations (directly or through a parent authorization) or the Owner user type. The `GetServerTelemetry*` queries in MJServer's `TelemetryResolver` now need Owner privileges or the `Diagnostics: Run Sessions` authorization. `WithoutDiagnosticCapture` in `@memberjunction/core` suppresses capture only in the current async context when a context provider is registered. `GraphQLDataProvider.ClearClientCache` also deletes the `MJ_Diagnostics` IndexedDB database. `mj diag` reads the private key from `--private-key-file` or `MJ_DIAG_PRIVATE_KEY`. MJServer logs only the user ID for a verified token.
- 223669e: Fresh installs migrate again. The `V202610171900` migration (AI Agent User Policies and User Routine wake) refreshed entity field metadata for the whole core schema, which collided on `UQ_EntityField_EntityID_Sequence` on any new database; the refresh is now limited to the entities that migration changes. Generated code is regenerated to match a clean database: deprecated fields (AI Agent Run `AgentState`; Conversation Detail `SuggestedResponses`, `ArtifactID`, `ArtifactVersionID`) no longer appear on their generated forms, and AI Agent User Policy's `CalendarChannelMode` moves to its column position. The Angular class-registration manifests now include `MJAIAgentUserPolicyEntity`.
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

- 7e57b48: Introduce `@memberjunction/ng-record-clone`: an embeddable clone wizard (`mj-record-clone-panel`) and a slide-in wrapper (`mj-record-clone-slide-in`) built on the generic `mj-slide-panel`, plus the plan tree, values, review, progress, result and lineage-chip building blocks.
  The `ng-base-forms` record toolbar gains a built-in Clone action, enabled by `FormToolbarConfig.ShowCloneButton` and shown only for entities whose clone configuration is enabled, with `BeforeClone` and `CloneCompleted` outputs.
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

- c159e2f: MJAPI can now live under a path prefix without per-route CDN patches (#5674). A new setting, `MJAPI_BASE_PATH` (default `/`), is the prefix MJAPI mounts every route under. `GRAPHQL_ROOT_PATH` stays only where Apollo listens, and `MJAPI_PUBLIC_URL` stays where the world reaches MJAPI.
  - **`ApiRoute(subpath, { absolute? })`** (new, `@memberjunction/server`): the mount path under `MJAPI_BASE_PATH`, or with `absolute` the public URL (`MJAPI_PUBLIC_URL` + subpath). Also exports `ApiRootPath()`, `ConfiguredPublicUrl()`, `JoinApiRoute()` and `NormalizeApiRootPath()`.
  - **Core mounts** (`/healthcheck`, `/oauth`, `/esignature`, `/media`, `/realtime/sdp-exchange`, `/magic-link`, `/widget`, `/realtime/verify`, `/health/extensions`, `/auth`) are composed under the base path, as are the magic-link and realtime-verify form actions, `CreateMediaAccessToken`'s URL and `CreateUploadStageToken`'s `Url`.
  - **Server extensions:** every `RootPath` is relative to the base path. `PrepareServerExtensionConfigs({ apiRootPath })` composes the mount path (new `ComposeServerExtensionMountPath`), and `ServerExtensionInitContext.apiRootPath` carries it. `graphqlRootPath` is no longer a reserved root, and `CoreReservedServerExtensionRoots()` no longer takes it.
  - **Explorer is told where MJAPI is.** New optional `MJAPI_URI` environment value (`MJEnvironmentConfig`, `WorkspaceEnvironment`, `GraphQLProviderConfigData.MJAPIURL`) and `ResolveMJAPIURL(mjapiUrl)` in `@memberjunction/core`. When set, the auth-provider catalog, the Login Studio sign-in page, the healthcheck poll, the OAuth code exchange and the upload-stage POST use it as given. When unset, each keeps exactly its previous behaviour.
  - Default config changes nothing: with `MJAPI_BASE_PATH` and `MJAPI_URI` unset, every mount path, emitted URL and Explorer request is unchanged, whatever `GRAPHQL_ROOT_PATH` is. REST stays at the origin-absolute `/api/v1`.

  **Opting in (`MJAPI_BASE_PATH=/api`, e.g. behind MJ Central's CloudFront, which forwards `/api/*` unstripped).** Every route moves under the prefix, and nothing on the MJ side reports a caller still using the old address. In the same change:
  - Set `MJAPI_PUBLIC_URL` to the prefixed address (`https://host/api`) so links MJAPI hands out carry it, and set Explorer's `MJAPI_URI` to the same. Server and Explorer switch together: either one alone leaves the login-provider catalog and the healthcheck pointing at the wrong place.
  - Re-register every URL an outside party holds, or keep a temporary edge redirect from the old path: provider webhooks (Open App extensions such as Orders' `/webhooks/payments` and `/webhooks/billcom`, telephony `/telephony/*` and `/meetings/teams`, Slack/Teams messaging, core `/esignature/webhook/:driverKey`), OAuth redirect URIs (`/oauth/callback`), and links already emailed (magic-link invites, realtime-verify links). Carrier URLs MJ registers itself (`BuildCallbackUrl`) follow automatically.
  - Remove CDN behaviors added per route for the old root paths once nothing calls them.
  - **Update your own MJExplorer app.** `packages/MJExplorer` is a starter template, not a published package, so this release does not change your copy. Its `src/main.ts` preloads the sign-in data before Angular starts and must pass `MJAPI_URI` through itself. Add `MJAPI_URI` to your `environment.ts` files, then change the two preload calls:

    ```ts
    AuthProviderCatalog.Preload(environment.GRAPHQL_URI, undefined, environment.MJAPI_URI),
    LoginScreenLoader.Load(environment.GRAPHQL_URI, undefined, environment.MJAPI_URI),
    ```

    If your `environment.ts` is a plain object literal without `MJAPI_URI`, type it as `MJEnvironmentConfig` from `@memberjunction/ng-bootstrap` so the property exists. Everything after bootstrap (healthcheck, OAuth exchange, uploads, the login screen) reads `MJAPI_URI` from the environment you already pass to `MJExplorerAppModule.forRoot()`; no other change is needed. Skipping this step does not break sign-in. The provider list and the Login Studio design just fall back to the compiled defaults.

  Telephony media WebSocket URLs (`/telephony/*/media`) and `/realtime-proxy` do not move.

- 21f9e15: Add `ConnectGraphQLClient` for embeds that need an authenticated client without the full metadata boot (#4887). `SetupGraphQLClient` now rejects when no metadata loaded, carrying the metadata download's failure as the cause (a user with no roles still gets the no-roles screen in Explorer and Bootstrap apps); the metadata refresh-check throttle is armed only by a successful check, and a failed metadata download no longer locks out an immediate retry; a cold boot no longer re-fetches the current user. Switching credentials on the provider (for example an anonymous connection upgraded to a login) rebuilds its GraphQL client so requests carry the new identity.
- 6849b00: Conversation folders (`MJ: Projects`) get a three-tier permission model: Private (the default for new folders, owner only), Shared (granted to users or roles through `MJ: Resource Permissions` with the new `Projects` resource type) and Public (`OwnerUserID` null). A conversation in a Shared or Public folder is listed for the people the folder is shared with, at the folder's level (View for a Public folder), only when its owner opts in with `inheritFolderAccess: true` in `AdditionalData`; by default it stays visible only to its owner and the people it is shared with. Each folder is shared on its own: a subfolder does not inherit its parent's grants, the same rule the server's read filter applies.

  Only a conversation's owner can move it to another folder, change its owner, or change whether it inherits its folder's access; `MJConversationEntityServer` refuses anyone else, and the list and chat header ask before moving an inheriting conversation into a Shared or Public folder. Only a folder's owner can change its owner or parent, including making it Public; the new `MJProjectEntityServer` refuses anyone else, and nobody can claim a Public folder. `MJ: Projects` updates always baseline on the stored row, so the owner check holds even if a host turns off record-change tracking for folders. Nobody, the server included, can move a folder into itself or one of its subfolders. The server saves `AdditionalData` as compact JSON and refuses a value the list's SQL filter and the parser would read differently, so they agree on whether a conversation inherits. Both checks exempt the server itself and the system user, so agent runs as the system user (for example a widget agent using an update-record action) can still move or change these. The upgrade migration backfills `OwnerUserID` on legacy folders (the folder's creator first), so they do not all become Public, and widens the UI role's read filter on `MJ: Projects` to folders shared with the user or their roles. It leaves conversations alone: inheritance is off until an owner turns it on, so none becomes visible to anyone who could not see it before.

  Folder sharing decides which conversations appear in a person's list. It is not a read boundary on its own: core ships no UI-role row-level security on `MJ: Conversations` or `MJ: Conversation Details`, so a host that needs hard read isolation must supply that RLS.

- 513e608: Add pipeline type picker, capability-aware output filtering and validation, Decision-specific constraint editors, and type badges for Feature Pipelines. What each pipeline type can produce is now one rule set, shared by the server, the builder and the save check. A Decision pipeline reads enum values and descriptions from its own entity's fields only; before, it read them from any entity with a field of the same name. An enum reads field metadata only when it sets FromFieldMetadata or lists no values, and only a type that needs listed values (Decision) requires them.

  A Record Process now refuses at save an Infer pipeline its type cannot run, on both tiers and every save path, through the shared MJRecordProcessEntityExtended; the Record Process form also refuses while the builder reports errors. The builder loads and edits CaptureReasoning, and keeps Watermark. Its pickers now show the saved pipeline type, prompt, entity document, target and constraint, not the first option, and a placeholder when the saved value is not offered.

- 91be34f: Gemini Live on Gemini Enterprise (Vertex AI): a server driver and a browser driver. `GeminiEnterpriseRealtime` (`@memberjunction/ai-vertex`) reads `AI_VENDOR_API_KEY__GeminiEnterpriseRealtime` (or a run's key), a JSON string in the shapes `VertexLLM` takes: an inline service account, a key-file path (environment key only), or neither for Application Default Credentials. A client-direct session goes through MJAPI's realtime relay: the mint issues one relay session per call, whose policy writes the Live setup from the connect config and adds a `google-auth-library` bearer token (scope `cloud-platform`) on each upstream open, never at the mint. The browser gets the relay URL, with the ticket in its path, and a pact whose config holds only the response modalities and the avatar's name: no system prompt, no tools, no credential. The upstream is the Vertex AI `v1` Live socket on the location's host (`us` and `eu` on `aiplatform.<location>.rep.googleapis.com`); the mint warns when the location is not `us`, `eu` or `us-central1`. A bridged session uses `@google/genai` in Vertex mode, audio only. The constructor never throws; a key that cannot be read fails the session with a reason that quotes none of it. `GeminiEnterpriseRealtimeClient` (`'gemini-enterprise'`, `@memberjunction/ai-realtime-client`) runs the web SDK in Vertex mode against the relay URL with a placeholder API key that never leaves the page, always states its response modalities (VIDEO while it shows the avatar), and resumes on the same URL. Both Vertex drivers now read their key through shared helpers (`ParseVertexAICredentials`, `VertexKeySourceOf`, `CreateVertexAuthClient`, `VertexGenAIOptions`) and build the `google-auth-library` client themselves instead of passing the deprecated `keyFile` or `credentials` options to `GoogleAuth`: an inline service account becomes a `JWT` client with the `cloud-platform` scope, and a key without credentials still uses Application Default Credentials. **Change to run-key handling in `VertexLLM`: a key may name a key file (`keyFilePath`) only when it is the driver's environment key (`AI_VENDOR_API_KEY__VertexLLM`; `AI_VENDOR_API_KEY__GeminiEnterpriseRealtime` for the realtime driver), byte for byte. A run's key (`apiKeys`), an MJ Credential (the Google Cloud Platform credential type's Key File Path) or any other key that names a key file is refused when the client is created, with an error that does not quote the path; use an inline service account (`serviceAccountJson`) or Application Default Credentials instead.** Environment keys behave as before: MJ reads the key file and builds the client for its `type` (service account, authorized user, impersonated service account, external account, GDCH). The file is now read when the client is created rather than at the first request, and its errors no longer quote the path. `GeminiRealtime` gains the protected `SessionPactFor`. The realtime runtime keeps the new client from being tree-shaken, and the server and browser class-registration manifests register the two drivers. Integration checks RD13 (the avatar from the voiced agent's persona, through the session prep) and RD14 (every realtime vendor DriverClass resolves). Nothing selects the Enterprise driver until its vendor row ships.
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

- 663ff80: Regenerate the class-registration manifests so they include the per-connection integration catalog entities (`MJCompanyIntegrationObjectEntity`, `MJCompanyIntegrationObjectFieldEntity`) and the local dev auth providers (`MJLocalDevProvider`, `LocalDevProvider`). Without them those classes can be tree-shaken out of bootstrapped apps, and `next`'s manifest freshness check fails.
- b1e628e: Removes the legacy pre-`mjButton` button system from the Explorer global stylesheet (`_common.scss`): `.mj-btn-primary`, `.mj-btn-secondary`, `.mj-btn-ghost`, `.mj-btn-icon-only`, `.mj-btn-sm`, `.mj-btn-lg`, and the `.mj-btn-icon` child rule, plus two viewport overrides of `.mj-btn`. Buttons use `mjButton` with `variant`/`size` inputs, or the BEM classes `mj-btn mj-btn--<variant> mj-btn--<size>` where a directive cannot be applied. Class-for-class: `mj-btn-primary` → `mj-btn--primary`; `mj-btn-secondary` (transparent, brand border) → `mj-btn--outline`; `mj-btn-ghost` → `mj-btn--flat`; `mj-btn-icon-only` → `mj-btn--icon`; `mj-btn-sm` → `mj-btn--sm`; `mj-btn-lg` → `mj-btn--lg`. Also removes the dead Kendo-era icon-card and skip-icon rule sets (`.mj-icon-card*`, `.mj-card-icon*`, `.mj-card-actions`, `.skip-icon*`, every `.k-*` selector) and tokenizes the stylesheet's remaining hardcoded colors; the modal backdrop now uses `--mj-bg-overlay`. The Files grid's row action buttons now use `mj-btn--flat mj-btn--sm` instead of the undefined `mj-btn-flat mj-btn-sm`. Apps that consume `@memberjunction/ng-explorer-app/dist/styles.scss` and still write any removed class in a template should migrate to `mjButton`. Follow-ups landed in the same change: the parallel single-dash `.mj-btn-*` selectors in `_shared-patterns.scss` and explorer-settings are gone (explorer-settings' unused `_md3-shared.css` is deleted outright); the consumer-less `.mj-modal-overlay` / `.mj-modal` / `.mj-modal-sm..xl` / `.mj-modal-close` / `.mj-modal-confirm*` / `.mj-modal-loading*` rules are removed while `.mj-modal-header/-body/-footer` stay; the Files grid drops its unreachable `.grid-action-btn` / `.action-buttons` component CSS; and the two leftover Kendo drawer `querySelector` calls in the Explorer shell and `MJInitializationService.NavigateToInitialRoute` are removed (a bare `/` initial path is left to the router's default route, which is what already happened).
- f0db019: Regenerate the class-registration manifests so `RecordProcessFormComponentExtended` and `RecordProcessFormPolicy` are wired in. Both were added with `@RegisterClassEx` in #4636 without regenerating the manifests, leaving `Build` red on `next` at the freshness gate — and, more importantly, leaving the policy eligible for tree-shaking in bundled apps, which would silently drop the Record Processes form's lead-group decoration.
- Updated dependencies [0d81c53]
- Updated dependencies [abf8778]
- Updated dependencies [622f166]
- Updated dependencies [f555162]
- Updated dependencies [043f418]
- Updated dependencies [1419ba7]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [96d6ec2]
- Updated dependencies [a709bb6]
- Updated dependencies [39b35f1]
- Updated dependencies [d17de94]
- Updated dependencies [c8409ce]
- Updated dependencies [e97d95c]
- Updated dependencies [51c469d]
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
- Updated dependencies [0eeb89d]
- Updated dependencies [ecf36eb]
- Updated dependencies [cc36de5]
- Updated dependencies [9cb815b]
- Updated dependencies [709de1a]
- Updated dependencies [c159e2f]
- Updated dependencies [29129bd]
- Updated dependencies [5114c10]
- Updated dependencies [37891d3]
- Updated dependencies [6ad6434]
- Updated dependencies [155aa45]
- Updated dependencies [e4c355e]
- Updated dependencies [4412e85]
- Updated dependencies [6dce70c]
- Updated dependencies [6cd23e1]
- Updated dependencies [51634e7]
- Updated dependencies [1d6e3e8]
- Updated dependencies [de2dc2f]
- Updated dependencies [822ed69]
- Updated dependencies [d2db108]
- Updated dependencies [dfe40a4]
- Updated dependencies [1da00cb]
- Updated dependencies [d43d86e]
- Updated dependencies [b5955fb]
- Updated dependencies [0dbd455]
- Updated dependencies [a3539d2]
- Updated dependencies [dde482c]
- Updated dependencies [db39145]
- Updated dependencies [41274aa]
- Updated dependencies [f7a43b2]
- Updated dependencies [0581392]
- Updated dependencies [a4b23b7]
- Updated dependencies [91cba84]
- Updated dependencies [1ea684f]
- Updated dependencies [95c7682]
- Updated dependencies [b14c72f]
- Updated dependencies [cc41d33]
- Updated dependencies [281724a]
- Updated dependencies [a6a4656]
- Updated dependencies [c671f85]
- Updated dependencies [49f26d9]
- Updated dependencies [660ef45]
- Updated dependencies [961d529]
- Updated dependencies [5e4205c]
- Updated dependencies [8f370b3]
- Updated dependencies [0cc6b08]
- Updated dependencies [7be1684]
- Updated dependencies [21f9e15]
- Updated dependencies [1090caa]
- Updated dependencies [c8c48e1]
- Updated dependencies [f2248d5]
- Updated dependencies [81aea34]
- Updated dependencies [7384dd6]
- Updated dependencies [75d4e8c]
- Updated dependencies [6849b00]
- Updated dependencies [67f6c85]
- Updated dependencies [ac9b00b]
- Updated dependencies [9d6f675]
- Updated dependencies [b4e2ceb]
- Updated dependencies [9898079]
- Updated dependencies [eb3a8d3]
- Updated dependencies [0b509c0]
- Updated dependencies [189b702]
- Updated dependencies [5037000]
- Updated dependencies [5465489]
- Updated dependencies [3bace5a]
- Updated dependencies [88e6902]
- Updated dependencies [709f269]
- Updated dependencies [0cd4b44]
- Updated dependencies [953086f]
- Updated dependencies [142d524]
- Updated dependencies [83486cf]
- Updated dependencies [a4246f5]
- Updated dependencies [bb3028a]
- Updated dependencies [6dc3aa9]
- Updated dependencies [24fce37]
- Updated dependencies [64f155a]
- Updated dependencies [c87f87a]
- Updated dependencies [f4cd5fb]
- Updated dependencies [e1fd4c1]
- Updated dependencies [a3d6182]
- Updated dependencies [28fdf22]
- Updated dependencies [4248fb3]
- Updated dependencies [e1dd673]
- Updated dependencies [664baea]
- Updated dependencies [f3c6161]
- Updated dependencies [beacbb2]
- Updated dependencies [c6b4b85]
- Updated dependencies [d29b5c2]
- Updated dependencies [59e32e0]
- Updated dependencies [d122a41]
- Updated dependencies [0a7c255]
- Updated dependencies [0adaf76]
- Updated dependencies [5ee02db]
- Updated dependencies [0ff7523]
- Updated dependencies [0ff7523]
- Updated dependencies [520bd09]
- Updated dependencies [520bd09]
- Updated dependencies [f7d5ab5]
- Updated dependencies [b5c11d3]
- Updated dependencies [c4645bc]
- Updated dependencies [d86bcbc]
- Updated dependencies [a9e96dd]
- Updated dependencies [2d4bf8d]
- Updated dependencies [6c92b0d]
- Updated dependencies [c30593a]
- Updated dependencies [555a3f3]
- Updated dependencies [307da67]
- Updated dependencies [c7418dc]
- Updated dependencies [5d83ba4]
- Updated dependencies [42df19d]
- Updated dependencies [cc0814d]
- Updated dependencies [4283a82]
- Updated dependencies [a65dfb8]
- Updated dependencies [d6b39c4]
- Updated dependencies [5f0baf7]
- Updated dependencies [f65fec7]
- Updated dependencies [513e608]
- Updated dependencies [ef43cf3]
- Updated dependencies [6e6e3f1]
- Updated dependencies [9d73096]
- Updated dependencies [ea4080e]
- Updated dependencies [9b5b489]
- Updated dependencies [b68a687]
- Updated dependencies [cb205de]
- Updated dependencies [b44c7cf]
- Updated dependencies [0ab85d7]
- Updated dependencies [d67c8c0]
- Updated dependencies [a785e48]
- Updated dependencies [0c634ba]
- Updated dependencies [a6f8c1c]
- Updated dependencies [f78fd63]
- Updated dependencies [08f8966]
- Updated dependencies [48c9cd2]
- Updated dependencies [56d7614]
- Updated dependencies [223669e]
- Updated dependencies [1ce4217]
- Updated dependencies [6aa41c7]
- Updated dependencies [af9269e]
- Updated dependencies [683f652]
- Updated dependencies [26c0178]
- Updated dependencies [594f2e0]
- Updated dependencies [914e6ff]
- Updated dependencies [67f6c85]
- Updated dependencies [a8be410]
- Updated dependencies [f215220]
- Updated dependencies [b87e4ac]
- Updated dependencies [b2441c3]
- Updated dependencies [d665a6e]
- Updated dependencies [7316ac3]
- Updated dependencies [91be34f]
- Updated dependencies [8ef5e86]
- Updated dependencies [596855c]
- Updated dependencies [fdf6669]
- Updated dependencies [4c682c1]
- Updated dependencies [f325baa]
- Updated dependencies [2274f42]
- Updated dependencies [7e57b48]
- Updated dependencies [35ed364]
- Updated dependencies [50241c8]
- Updated dependencies [fc24fc4]
- Updated dependencies [6207578]
- Updated dependencies [9ce7cf4]
- Updated dependencies [0fb3649]
- Updated dependencies [131f3c4]
- Updated dependencies [6fd16d2]
- Updated dependencies [2c38278]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [705ab4e]
- Updated dependencies [5df9486]
- Updated dependencies [a7da50b]
- Updated dependencies [0f04590]
- Updated dependencies [0c68021]
- Updated dependencies [dd34a5c]
- Updated dependencies [90eea38]
- Updated dependencies [5fed75a]
- Updated dependencies [4c0eaec]
- Updated dependencies [2cb5498]
- Updated dependencies [e225ece]
- Updated dependencies [3b7c949]
- Updated dependencies [1cb1d52]
- Updated dependencies [96daca8]
- Updated dependencies [aa912ca]
- Updated dependencies [1d43161]
- Updated dependencies [09c7d57]
- Updated dependencies [f26084f]
- Updated dependencies [45ba6be]
- Updated dependencies [318084b]
- Updated dependencies [69bf67c]
- Updated dependencies [fe39606]
- Updated dependencies [542795b]
- Updated dependencies [95e5dd9]
- Updated dependencies [b081ac9]
- Updated dependencies [c157749]
- Updated dependencies [db39145]
- Updated dependencies [f48dffc]
- Updated dependencies [41c2c08]
- Updated dependencies [630bb88]
- Updated dependencies [e69634e]
- Updated dependencies [7658d68]
- Updated dependencies [7110019]
- Updated dependencies [eedb293]
- Updated dependencies [6779eed]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [fcc3f03]
- Updated dependencies [87aa6e0]
- Updated dependencies [1214eca]
- Updated dependencies [29b6ec3]
- Updated dependencies [1141164]
- Updated dependencies [44faf83]
- Updated dependencies [efe4738]
- Updated dependencies [17cc774]
- Updated dependencies [1403d04]
- Updated dependencies [dae1d31]
- Updated dependencies [bfd67c6]
- Updated dependencies [575bfae]
- Updated dependencies [a610c6e]
- Updated dependencies [80905a1]
- Updated dependencies [4c97994]
- Updated dependencies [397ae9a]
- Updated dependencies [08b3d7b]
- Updated dependencies [20650af]
- Updated dependencies [7e72c86]
- Updated dependencies [dbc3462]
- Updated dependencies [e9ab27b]
- Updated dependencies [130cc7e]
- Updated dependencies [d9da1ad]
- Updated dependencies [0cc6b08]
- Updated dependencies [a17a228]
- Updated dependencies [21175fa]
- Updated dependencies [8a26af6]
- Updated dependencies [6b08ebf]
- Updated dependencies [5fed75a]
- Updated dependencies [ee1f0d9]
- Updated dependencies [ce758af]
- Updated dependencies [ff73341]
- Updated dependencies [89a5b59]
- Updated dependencies [2cd8411]
- Updated dependencies [2a7a098]
- Updated dependencies [c5472d2]
- Updated dependencies [4fb501e]
- Updated dependencies [c388714]
- Updated dependencies [5a5f8d5]
- Updated dependencies [666d078]
- Updated dependencies [ae78a45]
- Updated dependencies [b2f8b5b]
- Updated dependencies [4cff918]
- Updated dependencies [9845c00]
- Updated dependencies [dcfdda4]
- Updated dependencies [d714f25]
- Updated dependencies [989b3d0]
- Updated dependencies [4889ca0]
- Updated dependencies [ca2791b]
- Updated dependencies [1ea4085]
- Updated dependencies [975948b]
- Updated dependencies [22c9074]
- Updated dependencies [88b85fc]
- Updated dependencies [7f243eb]
- Updated dependencies [a3fcce8]
- Updated dependencies [a08ed58]
- Updated dependencies [2bc4677]
- Updated dependencies [42f8016]
- Updated dependencies [6b587b3]
- Updated dependencies [891dc77]
- Updated dependencies [98dbb78]
- Updated dependencies [0a952ee]
- Updated dependencies [ee81865]
- Updated dependencies [efbe5f5]
- Updated dependencies [cb1e602]
- Updated dependencies [a70af2d]
- Updated dependencies [aee2d53]
- Updated dependencies [279b93e]
- Updated dependencies [84a0c60]
- Updated dependencies [84fc9d4]
- Updated dependencies [5acbec6]
- Updated dependencies [5984aea]
- Updated dependencies [038f7dc]
- Updated dependencies [87babe6]
- Updated dependencies [54cd610]
- Updated dependencies [1bed7f7]
- Updated dependencies [8420f36]
- Updated dependencies [6328ed3]
- Updated dependencies [b6b3990]
- Updated dependencies [3977917]
- Updated dependencies [20d1f4a]
- Updated dependencies [f1fb411]
- Updated dependencies [f0c78c3]
- Updated dependencies [d61b425]
- Updated dependencies [4ef13d6]
- Updated dependencies [6a19f78]
- Updated dependencies [e402de5]
- Updated dependencies [74d9357]
- Updated dependencies [a5b4a72]
- Updated dependencies [72dd65c]
- Updated dependencies [8b90b41]
- Updated dependencies [7fb8598]
- Updated dependencies [d0df5a1]
- Updated dependencies [d853bf8]
- Updated dependencies [e293b68]
- Updated dependencies [44428b5]
- Updated dependencies [1b8791e]
- Updated dependencies [eee025e]
- Updated dependencies [02bb563]
- Updated dependencies [104125c]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [7a7ae31]
- Updated dependencies [7d9b179]
- Updated dependencies [db4e210]
- Updated dependencies [d296edd]
- Updated dependencies [66fd011]
- Updated dependencies [dc04823]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [509d2aa]
- Updated dependencies [68f5c01]
- Updated dependencies [093e0dd]
- Updated dependencies [f41442f]
- Updated dependencies [196160a]
- Updated dependencies [afe9eb4]
- Updated dependencies [5513c2a]
- Updated dependencies [90829e3]
- Updated dependencies [b1e628e]
- Updated dependencies [1d29837]
- Updated dependencies [36cdad5]
- Updated dependencies [c9e1891]
- Updated dependencies [5986939]
- Updated dependencies [8655198]
- Updated dependencies [4d647e6]
- Updated dependencies [7bcba8c]
- Updated dependencies [c35f7e5]
- Updated dependencies [8c120db]
- Updated dependencies [bea2386]
- Updated dependencies [9a2d7cc]
- Updated dependencies [bb33c77]
- Updated dependencies [3ab85f9]
- Updated dependencies [aac148b]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [f2f6f4b]
- Updated dependencies [8d1a373]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [c7d1170]
- Updated dependencies [36a3f9e]
- Updated dependencies [a750fa5]
- Updated dependencies [382b9aa]
- Updated dependencies [539dfe3]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [0a3a56a]
- Updated dependencies [7a08dc1]
- Updated dependencies [005612e]
- Updated dependencies [cf50330]
- Updated dependencies [cbddadb]
- Updated dependencies [bfa2621]
- Updated dependencies [d046715]
- Updated dependencies [60bd774]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [ac18db8]
- Updated dependencies [35da130]
- Updated dependencies [c4645bc]
- Updated dependencies [72e082b]
- Updated dependencies [5b41d48]
- Updated dependencies [4b9542c]
- Updated dependencies [28c92e0]
- Updated dependencies [5f707d1]
- Updated dependencies [369e229]
- Updated dependencies [ba00ac7]
- Updated dependencies [8a5d2c0]
- Updated dependencies [d13cf6b]
- Updated dependencies [aca4317]
- Updated dependencies [d52f9ba]
- Updated dependencies [d0a8dbf]
- Updated dependencies [c8d1e70]
- Updated dependencies [fbad999]
- Updated dependencies [ec97ad4]
- Updated dependencies [b1b6d3d]
- Updated dependencies [fb267da]
- Updated dependencies [0e5a4cd]
- Updated dependencies [d1b1958]
- Updated dependencies [e962151]
- Updated dependencies [b968642]
- Updated dependencies [af57e8d]
- Updated dependencies [68a7e3b]
- Updated dependencies [718b01c]
- Updated dependencies [da449bb]
- Updated dependencies [19119a8]
- Updated dependencies [74c5280]
- Updated dependencies [57fea6a]
- Updated dependencies [374b1a4]
- Updated dependencies [2c590b0]
- Updated dependencies [e1f2583]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e2fa695]
- Updated dependencies [e8258a1]
- Updated dependencies [2854a2e]
- Updated dependencies [03c085c]
- Updated dependencies [28df136]
- Updated dependencies [0bee327]
- Updated dependencies [6ab86a7]
- Updated dependencies [f00d5fc]
- Updated dependencies [b0b2cc9]
- Updated dependencies [8766e99]
- Updated dependencies [dc38250]
- Updated dependencies [f8ddfdc]
- Updated dependencies [fc3da91]
- Updated dependencies [49e0bd8]
  - @memberjunction/core-entities@6.2.0
  - @memberjunction/ng-core-entity-forms@6.2.0
  - @memberjunction/actions-base@6.2.0
  - @memberjunction/ai-core-plus@6.2.0
  - @memberjunction/ng-conversations@6.2.0
  - @memberjunction/ng-explorer-core@6.2.0
  - @memberjunction/ai-engine-base@6.2.0
  - @memberjunction/core@6.2.0
  - @memberjunction/graphql-dataprovider@6.2.0
  - @memberjunction/ai-realtime-client@6.2.0
  - @memberjunction/ng-dashboards@6.2.0
  - @memberjunction/ng-entity-viewer@6.2.0
  - @memberjunction/ng-shared@6.2.0
  - @memberjunction/ng-auth-services@6.2.0
  - @memberjunction/ng-file-storage@6.2.0
  - @memberjunction/ng-artifacts@6.2.0
  - @memberjunction/ai-vectors-memory@6.2.0
  - @memberjunction/tag-engine-base@6.2.0
  - @memberjunction/ng-clustering@6.2.0
  - @memberjunction/communication-types@6.2.0
  - @memberjunction/ng-dashboard-viewer@6.2.0
  - @memberjunction/feature-pipelines@6.2.0
  - @memberjunction/entity-communications-base@6.2.0
  - @memberjunction/ng-entity-action-ux@6.2.0
  - @memberjunction/ng-explorer-settings@6.2.0
  - @memberjunction/rubrics-base@6.2.0

## 6.2.0-edge.8

### Minor Changes

- 59e32e0: Add Diagnostic Bundles: scoped diagnostic sessions that capture server logs, SQL and traces and client logs, network, telemetry and breadcrumbs; a two-stage scrubber; the `.mjdiag` archive format with structural verification; X25519 + AES-256-GCM envelope encryption; an MJAPI intake endpoint with quarantine-then-promote storage; automated findings; and CLI and Explorer surfaces. Adds the diagnostic session, chunk and bundle tables and their metadata. Adds the `MJ: Diagnostic Sender Registrations` table: a sender enrols once with a one-time registration code, then signs every intake request with `MJDiag-Ed25519`, so the intake endpoint reads no API key. Adds the `Diagnostics.IssueSenderRegistrationCode` and `Diagnostics.EnrolSender` remote operations and the `Diagnostics Sender Key` and `Diagnostics Intake Key` credential types. Adds `SanitizeForLog` to `@memberjunction/global`. `BaseServerMiddleware.Initialize` and `ConfigureExpressApp` now receive an optional `ServerMiddlewareContext` that carries the server's `ApiRoute` builder. The Slack messaging extension and the component-registry auth example log request values on one line. `Diagnostics.RevokeSender` and `Diagnostics.ReactivateSender` revoke and reactivate a sender; a direct save of a sender registration needs `Diagnostics: Manage Intake` and cannot change its status, key, code or timestamp fields. The `MJ: Diagnostic Sender Registrations` form has **Revoke** and **Reactivate** toolbar buttons that call these operations. `FormToolbarActionLifecycleContext` in `@memberjunction/ng-base-forms` gains an optional `Injector` (the form container's injector), so a toolbar action can resolve Angular services such as `MJConfirmService`. `BaseFormComponent.RefreshRecord` accepts an optional `{ ShowSuccessNotification: false }` that skips the "Record refreshed" notification. The intake routes and `POST /enroll` answer 503 when the registration lookup fails. Adds the `Diagnostics.External.AllowUnscrubbedSend` setting: a bundle sent to an external collector must be built with literal scrubbing unless it is `true`. `Diagnostics.GetMySessionStatus` returns `CaptureEnabled` and `RequireLiteralScrubbing`. Diagnostics access comes only from the `Diagnostics: *` authorizations (directly or through a parent authorization) or the Owner user type. The `GetServerTelemetry*` queries in MJServer's `TelemetryResolver` now need Owner privileges or the `Diagnostics: Run Sessions` authorization. `WithoutDiagnosticCapture` in `@memberjunction/core` suppresses capture only in the current async context when a context provider is registered. `GraphQLDataProvider.ClearClientCache` also deletes the `MJ_Diagnostics` IndexedDB database. `mj diag` reads the private key from `--private-key-file` or `MJ_DIAG_PRIVATE_KEY`. MJServer logs only the user ID for a verified token.
- 539dfe3: Add Semantic Graph substrate (`MJ: Graph Types`, `MJ: Graph Concept Types`, `MJ: Graph Authority Tiers`, `MJ: Graphs`, `MJ: Graph Concepts`, `MJ: Graph Edge Types`, `MJ: Graph Edge Type Endpoints`, `MJ: Graph Edge Providers`, `MJ: Graph Edges`, and `ContentSource.GraphID`), Content Pipeline `GraphStage` with `EntityGraphOverlayStore` and `DeterministicConceptSynthesizer`, deterministic `TaskGraph` DAG similarity & workflow health telemetry in `@memberjunction/ai-core-plus`, and Semantic Graph & Canon Explorer UI in `@memberjunction/ng-graph-view` and `@memberjunction/ng-dashboards`.

### Patch Changes

- 6849b00: Conversation folders (`MJ: Projects`) get a three-tier permission model: Private (the default for new folders, owner only), Shared (granted to users or roles through `MJ: Resource Permissions` with the new `Projects` resource type) and Public (`OwnerUserID` null). A conversation in a Shared or Public folder is listed for the people the folder is shared with, at the folder's level (View for a Public folder), only when its owner opts in with `inheritFolderAccess: true` in `AdditionalData`; by default it stays visible only to its owner and the people it is shared with. Each folder is shared on its own: a subfolder does not inherit its parent's grants, the same rule the server's read filter applies.

  Only a conversation's owner can move it to another folder, change its owner, or change whether it inherits its folder's access; `MJConversationEntityServer` refuses anyone else, and the list and chat header ask before moving an inheriting conversation into a Shared or Public folder. Only a folder's owner can change its owner or parent, including making it Public; the new `MJProjectEntityServer` refuses anyone else, and nobody can claim a Public folder. `MJ: Projects` updates always baseline on the stored row, so the owner check holds even if a host turns off record-change tracking for folders. Nobody, the server included, can move a folder into itself or one of its subfolders. The server saves `AdditionalData` as compact JSON and refuses a value the list's SQL filter and the parser would read differently, so they agree on whether a conversation inherits. Both checks exempt the server itself and the system user, so agent runs as the system user (for example a widget agent using an update-record action) can still move or change these. The upgrade migration backfills `OwnerUserID` on legacy folders (the folder's creator first), so they do not all become Public, and widens the UI role's read filter on `MJ: Projects` to folders shared with the user or their roles. It leaves conversations alone: inheritance is off until an owner turns it on, so none becomes visible to anyone who could not see it before.

  Folder sharing decides which conversations appear in a person's list. It is not a read boundary on its own: core ships no UI-role row-level security on `MJ: Conversations` or `MJ: Conversation Details`, so a host that needs hard read isolation must supply that RLS.

- Updated dependencies [6c36fb6]
- Updated dependencies [9cb815b]
- Updated dependencies [d2db108]
- Updated dependencies [c671f85]
- Updated dependencies [6849b00]
- Updated dependencies [0b509c0]
- Updated dependencies [59e32e0]
- Updated dependencies [5f0baf7]
- Updated dependencies [a6f8c1c]
- Updated dependencies [56d7614]
- Updated dependencies [f215220]
- Updated dependencies [9ce7cf4]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [dd34a5c]
- Updated dependencies [e69634e]
- Updated dependencies [539dfe3]
- Updated dependencies [ac18db8]
  - @memberjunction/core@6.2.0-edge.8
  - @memberjunction/core-entities@6.2.0-edge.8
  - @memberjunction/ng-conversations@6.2.0-edge.8
  - @memberjunction/ng-core-entity-forms@6.2.0-edge.8
  - @memberjunction/ng-auth-services@6.2.0-edge.8
  - @memberjunction/graphql-dataprovider@6.2.0-edge.8
  - @memberjunction/ng-dashboards@6.2.0-edge.8
  - @memberjunction/ng-explorer-core@6.2.0-edge.8
  - @memberjunction/ng-entity-viewer@6.2.0-edge.8
  - @memberjunction/actions-base@6.2.0-edge.8
  - @memberjunction/ai-core-plus@6.2.0-edge.8
  - @memberjunction/tag-engine-base@6.2.0-edge.8
  - @memberjunction/ng-artifacts@6.2.0-edge.8
  - @memberjunction/ai-engine-base@6.2.0-edge.8
  - @memberjunction/feature-pipelines@6.2.0-edge.8
  - @memberjunction/ai-vectors-memory@6.2.0-edge.8
  - @memberjunction/ng-explorer-settings@6.2.0-edge.8
  - @memberjunction/ng-shared@6.2.0-edge.8
  - @memberjunction/ng-clustering@6.2.0-edge.8
  - @memberjunction/ng-dashboard-viewer@6.2.0-edge.8
  - @memberjunction/ng-entity-action-ux@6.2.0-edge.8
  - @memberjunction/ng-file-storage@6.2.0-edge.8
  - @memberjunction/communication-types@6.2.0-edge.8
  - @memberjunction/entity-communications-base@6.2.0-edge.8
  - @memberjunction/rubrics-base@6.2.0-edge.8
  - @memberjunction/ai-realtime-client@6.2.0-edge.8

## 6.2.0-edge.7

### Minor Changes

- b0b2cc9: Add Video Studio (`@memberjunction/video-studio-core`, `@memberjunction/video-studio`, `@memberjunction/video-studio-render-worker`), including the Video Studio orchestrator agent and its Pre-Production, Render, Critic, and Repair stages, deterministic G1–G6 quality gates and rubric scoring, optional spoken voiceover narration (`VideoNarrationSpec.Enabled`) with automatic `<audio>` track injection in `BuildRenderBundle`, the isolated HyperFrames render worker and `LocalWorker`, `Remote`, and `Docker` render drivers, the Video Studio application (`Productions`, `Brand Kits`, `Archetypes`) with a built-in `ng-conversations` right-side slide-in copilot pinned to the Video Studio agent, the `Video Production` artifact type and viewer plugin, the `Produce Video` action, and the `VideoStudio.SetupHealth` remote operation and setup health card. Add general `MJ: Brand Kits` (`@memberjunction/ng-brand-kits`) for shared palette, typography, logo, voice, and generation policy management. The Video Studio pages share one right-side slide-in (chat from the first open, the brief above the composer, Iterate on the same conversation), pages can hide the floating chat bubble with `SuppressChatOverlay` in their agent context, and `@memberjunction/ng-brand-kits` adds a brand kit creator with a live preview. Add video generation (`BaseVideoGenerator`, `AIVideoRunner`, the Black Forest Labs FLUX 3 video driver, the `Generate Video` action, and `Per Second` pricing unit support), pre-call generation spend-cap enforcement, and FLUX.2 Pro endpoint, polling, and reported-cost recording fixes. Generated assets are always disclosed in the viewer, inline preview, review notes, and manifest provenance, never stand in for data or `NeverInvent` items, and any integrity criterion failure or synthetic person violation blocks delivery even when repair rounds are exhausted.

  Add the `Consult` sub-agent chat-handling channel (`AIAgent.ChatHandlingOption`, `AIAgent.MaxSubAgentConsultRounds`, `AIAgentRelationship.ChatHandlingOption`), caller-chosen sub-agent configuration presets (`AIAgentRelationship.ConfigurationPresetID`), sub-agent consultation and `resumeRunId` resumption across child, related, parallel, and native sub-agent paths, and root escalation to `MJ: AI Agent Requests` when consult rounds are exhausted. Add peer-to-peer Sage transfers (`Handoff` step type, inline `mj-agent-handoff-card`, conversation ownership chrome, and `FollowHandoffs` messaging-adapter support). `SaveAgentRunMedia` now persists `FileID` on `MJ: AI Agent Run Medias` rows, the artifact viewer registers dedicated Video and Audio plugins, and `AgentScheduledJobDriver` forwards `ConfigurationID` when starting scheduled agent runs.

  Task graphs opted in through agent metadata (`enableTaskGraphs`) now run through `LoopAgentType` with merged prompt parameters and parent hierarchy cycle guards. Explicit `@Sage` mentions or clicking Return to Sage ends specialist agent continuity in every conversation. Follow-up messages to a continued specialist agent resolve that agent's own configuration preset rather than forwarding the conversation manager's preset. Typing a reply in the conversation thread resumes an open sub-agent consult escalated to the user, matching the requests dashboard flow. `ChatHandlingOption = 'Retry'` re-prompts the loop and returns a sub-agent's question to the parent as a result rather than ending the run, capped by the unproductive-retry limit. Claude Opus 5.5, Claude Fable 5.1, Claude Sonnet 5.5, and Gemini 3.8 Flash now declare Image and File (and Gemini also Audio and Video) input modalities; Computer Use auto-select now picks Claude Opus 5.5 or Claude Fable 5.1 instead of the text-only fallback, which can change that feature's cost, and chat file attachments turn on for agents using these models. Also harden regex parsing in `@memberjunction/ai-form-builder` and `@memberjunction/database-designer-core` against polynomial backtracking (ReDoS).

  The Video Studio render worker requires Node >= 22 and system `ffmpeg` on `PATH`; the `Docker` render driver is recommended for production deployments.

### Patch Changes

- Updated dependencies [1419ba7]
- Updated dependencies [c93c0f8]
- Updated dependencies [ecf36eb]
- Updated dependencies [91cba84]
- Updated dependencies [1ea684f]
- Updated dependencies [a6a4656]
- Updated dependencies [8f370b3]
- Updated dependencies [c8c48e1]
- Updated dependencies [9d6f675]
- Updated dependencies [3bace5a]
- Updated dependencies [709f269]
- Updated dependencies [0cd4b44]
- Updated dependencies [953086f]
- Updated dependencies [f4cd5fb]
- Updated dependencies [555a3f3]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [d6b39c4]
- Updated dependencies [f65fec7]
- Updated dependencies [08f8966]
- Updated dependencies [48c9cd2]
- Updated dependencies [af9269e]
- Updated dependencies [0fb3649]
- Updated dependencies [2c38278]
- Updated dependencies [4c0eaec]
- Updated dependencies [b081ac9]
- Updated dependencies [eedb293]
- Updated dependencies [6779eed]
- Updated dependencies [397ae9a]
- Updated dependencies [89a5b59]
- Updated dependencies [efbe5f5]
- Updated dependencies [84a0c60]
- Updated dependencies [5984aea]
- Updated dependencies [4ef13d6]
- Updated dependencies [8b90b41]
- Updated dependencies [509d2aa]
- Updated dependencies [9a2d7cc]
- Updated dependencies [36a3f9e]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
- Updated dependencies [aca4317]
- Updated dependencies [da449bb]
- Updated dependencies [19119a8]
- Updated dependencies [b0b2cc9]
- Updated dependencies [f8ddfdc]
  - @memberjunction/actions-base@6.2.0-edge.7
  - @memberjunction/ai-core-plus@6.2.0-edge.7
  - @memberjunction/core-entities@6.2.0-edge.7
  - @memberjunction/ng-dashboards@6.2.0-edge.7
  - @memberjunction/ng-conversations@6.2.0-edge.7
  - @memberjunction/ng-core-entity-forms@6.2.0-edge.7
  - @memberjunction/core@6.2.0-edge.7
  - @memberjunction/graphql-dataprovider@6.2.0-edge.7
  - @memberjunction/ng-explorer-core@6.2.0-edge.7
  - @memberjunction/ai-engine-base@6.2.0-edge.7
  - @memberjunction/ng-entity-viewer@6.2.0-edge.7
  - @memberjunction/ng-auth-services@6.2.0-edge.7
  - @memberjunction/ai-realtime-client@6.2.0-edge.7
  - @memberjunction/ai-vectors-memory@6.2.0-edge.7
  - @memberjunction/feature-pipelines@6.2.0-edge.7
  - @memberjunction/ng-artifacts@6.2.0-edge.7
  - @memberjunction/ng-clustering@6.2.0-edge.7
  - @memberjunction/ng-dashboard-viewer@6.2.0-edge.7
  - @memberjunction/tag-engine-base@6.2.0-edge.7
  - @memberjunction/ng-explorer-settings@6.2.0-edge.7
  - @memberjunction/ng-file-storage@6.2.0-edge.7
  - @memberjunction/ng-shared@6.2.0-edge.7
  - @memberjunction/ng-entity-action-ux@6.2.0-edge.7
  - @memberjunction/communication-types@6.2.0-edge.7
  - @memberjunction/entity-communications-base@6.2.0-edge.7
  - @memberjunction/rubrics-base@6.2.0-edge.7

## 6.2.0-edge.6

### Minor Changes

- d43d86e: Schema for bound data access, approvals and calendar links (plan: `plans/bound-data-access-and-calendars.md`). `MJ: AI Agent Runs.BoundActionParams` stores a run's bound action parameters. `MJ: Query Parameters.IsServerSet` marks a parameter only server code may set. `MJ: User Views.Properties` holds a view's declared, typed inputs (JSONType `IUserViewProperty`). Queries, user views, dashboards and components gain an approval bound to a fingerprint of the approved definition (`ApprovedFingerprint`, `ApprovedByUserID`, `ApprovedAt`, `ApprovalComments`; `ApprovalStatus` on all but queries, which keep `Status`). New entities `MJ: Calendar Event Links` and `MJ: Calendar Sync States`. Additive only; nothing uses the new columns until the features that read them are built.

### Patch Changes

- 663ff80: Regenerate the class-registration manifests so they include the per-connection integration catalog entities (`MJCompanyIntegrationObjectEntity`, `MJCompanyIntegrationObjectFieldEntity`) and the local dev auth providers (`MJLocalDevProvider`, `LocalDevProvider`). Without them those classes can be tree-shaken out of bootstrapped apps, and `next`'s manifest freshness check fails.
- Updated dependencies [622f166]
- Updated dependencies [4c6a28b]
- Updated dependencies [cc36de5]
- Updated dependencies [709de1a]
- Updated dependencies [d43d86e]
- Updated dependencies [b5955fb]
- Updated dependencies [f7a43b2]
- Updated dependencies [0581392]
- Updated dependencies [cc41d33]
- Updated dependencies [281724a]
- Updated dependencies [1090caa]
- Updated dependencies [f2248d5]
- Updated dependencies [142d524]
- Updated dependencies [a4246f5]
- Updated dependencies [0ff7523]
- Updated dependencies [0ff7523]
- Updated dependencies [f7d5ab5]
- Updated dependencies [b5c11d3]
- Updated dependencies [c4645bc]
- Updated dependencies [6c92b0d]
- Updated dependencies [5d83ba4]
- Updated dependencies [a65dfb8]
- Updated dependencies [b68a687]
- Updated dependencies [cb205de]
- Updated dependencies [914e6ff]
- Updated dependencies [3b7c949]
- Updated dependencies [09c7d57]
- Updated dependencies [f26084f]
- Updated dependencies [1141164]
- Updated dependencies [dae1d31]
- Updated dependencies [a610c6e]
- Updated dependencies [4c97994]
- Updated dependencies [ff73341]
- Updated dependencies [cb1e602]
- Updated dependencies [7d9b179]
- Updated dependencies [db4e210]
- Updated dependencies [d296edd]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [68f5c01]
- Updated dependencies [36cdad5]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [bfa2621]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [c4645bc]
- Updated dependencies [5b41d48]
- Updated dependencies [718b01c]
- Updated dependencies [374b1a4]
  - @memberjunction/ai-core-plus@6.2.0-edge.6
  - @memberjunction/actions-base@6.2.0-edge.6
  - @memberjunction/core-entities@6.2.0-edge.6
  - @memberjunction/core@6.2.0-edge.6
  - @memberjunction/graphql-dataprovider@6.2.0-edge.6
  - @memberjunction/ng-core-entity-forms@6.2.0-edge.6
  - @memberjunction/ng-entity-viewer@6.2.0-edge.6
  - @memberjunction/ng-shared@6.2.0-edge.6
  - @memberjunction/ng-explorer-core@6.2.0-edge.6
  - @memberjunction/ng-dashboards@6.2.0-edge.6
  - @memberjunction/ng-auth-services@6.2.0-edge.6
  - @memberjunction/communication-types@6.2.0-edge.6
  - @memberjunction/ai-engine-base@6.2.0-edge.6
  - @memberjunction/ng-dashboard-viewer@6.2.0-edge.6
  - @memberjunction/ai-vectors-memory@6.2.0-edge.6
  - @memberjunction/ng-conversations@6.2.0-edge.6
  - @memberjunction/ai-realtime-client@6.2.0-edge.6
  - @memberjunction/entity-communications-base@6.2.0-edge.6
  - @memberjunction/ng-artifacts@6.2.0-edge.6
  - @memberjunction/feature-pipelines@6.2.0-edge.6
  - @memberjunction/tag-engine-base@6.2.0-edge.6
  - @memberjunction/ng-explorer-settings@6.2.0-edge.6
  - @memberjunction/ng-clustering@6.2.0-edge.6
  - @memberjunction/ng-entity-action-ux@6.2.0-edge.6
  - @memberjunction/ng-file-storage@6.2.0-edge.6
  - @memberjunction/rubrics-base@6.2.0-edge.6

## 6.2.0-edge.5

### Minor Changes

- 223669e: Fresh installs migrate again. The `V202610171900` migration (AI Agent User Policies and User Routine wake) refreshed entity field metadata for the whole core schema, which collided on `UQ_EntityField_EntityID_Sequence` on any new database; the refresh is now limited to the entities that migration changes. Generated code is regenerated to match a clean database: deprecated fields (AI Agent Run `AgentState`; Conversation Detail `SuggestedResponses`, `ArtifactID`, `ArtifactVersionID`) no longer appear on their generated forms, and AI Agent User Policy's `CalendarChannelMode` moves to its column position. The Angular class-registration manifests now include `MJAIAgentUserPolicyEntity`.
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

- c159e2f: MJAPI can now live under a path prefix without per-route CDN patches (#5674). A new setting, `MJAPI_BASE_PATH` (default `/`), is the prefix MJAPI mounts every route under. `GRAPHQL_ROOT_PATH` stays only where Apollo listens, and `MJAPI_PUBLIC_URL` stays where the world reaches MJAPI.
  - **`ApiRoute(subpath, { absolute? })`** (new, `@memberjunction/server`): the mount path under `MJAPI_BASE_PATH`, or with `absolute` the public URL (`MJAPI_PUBLIC_URL` + subpath). Also exports `ApiRootPath()`, `ConfiguredPublicUrl()`, `JoinApiRoute()` and `NormalizeApiRootPath()`.
  - **Core mounts** (`/healthcheck`, `/oauth`, `/esignature`, `/media`, `/realtime/sdp-exchange`, `/magic-link`, `/widget`, `/realtime/verify`, `/health/extensions`, `/auth`) are composed under the base path, as are the magic-link and realtime-verify form actions, `CreateMediaAccessToken`'s URL and `CreateUploadStageToken`'s `Url`.
  - **Server extensions:** every `RootPath` is relative to the base path. `PrepareServerExtensionConfigs({ apiRootPath })` composes the mount path (new `ComposeServerExtensionMountPath`), and `ServerExtensionInitContext.apiRootPath` carries it. `graphqlRootPath` is no longer a reserved root, and `CoreReservedServerExtensionRoots()` no longer takes it.
  - **Explorer is told where MJAPI is.** New optional `MJAPI_URI` environment value (`MJEnvironmentConfig`, `WorkspaceEnvironment`, `GraphQLProviderConfigData.MJAPIURL`) and `ResolveMJAPIURL(mjapiUrl)` in `@memberjunction/core`. When set, the auth-provider catalog, the Login Studio sign-in page, the healthcheck poll, the OAuth code exchange and the upload-stage POST use it as given. When unset, each keeps exactly its previous behaviour.
  - Default config changes nothing: with `MJAPI_BASE_PATH` and `MJAPI_URI` unset, every mount path, emitted URL and Explorer request is unchanged, whatever `GRAPHQL_ROOT_PATH` is. REST stays at the origin-absolute `/api/v1`.

  **Opting in (`MJAPI_BASE_PATH=/api`, e.g. behind MJ Central's CloudFront, which forwards `/api/*` unstripped).** Every route moves under the prefix, and nothing on the MJ side reports a caller still using the old address. In the same change:
  - Set `MJAPI_PUBLIC_URL` to the prefixed address (`https://host/api`) so links MJAPI hands out carry it, and set Explorer's `MJAPI_URI` to the same. Server and Explorer switch together: either one alone leaves the login-provider catalog and the healthcheck pointing at the wrong place.
  - Re-register every URL an outside party holds, or keep a temporary edge redirect from the old path: provider webhooks (Open App extensions such as Orders' `/webhooks/payments` and `/webhooks/billcom`, telephony `/telephony/*` and `/meetings/teams`, Slack/Teams messaging, core `/esignature/webhook/:driverKey`), OAuth redirect URIs (`/oauth/callback`), and links already emailed (magic-link invites, realtime-verify links). Carrier URLs MJ registers itself (`BuildCallbackUrl`) follow automatically.
  - Remove CDN behaviors added per route for the old root paths once nothing calls them.
  - **Update your own MJExplorer app.** `packages/MJExplorer` is a starter template, not a published package, so this release does not change your copy. Its `src/main.ts` preloads the sign-in data before Angular starts and must pass `MJAPI_URI` through itself. Add `MJAPI_URI` to your `environment.ts` files, then change the two preload calls:

    ```ts
    AuthProviderCatalog.Preload(environment.GRAPHQL_URI, undefined, environment.MJAPI_URI),
    LoginScreenLoader.Load(environment.GRAPHQL_URI, undefined, environment.MJAPI_URI),
    ```

    If your `environment.ts` is a plain object literal without `MJAPI_URI`, type it as `MJEnvironmentConfig` from `@memberjunction/ng-bootstrap` so the property exists. Everything after bootstrap (healthcheck, OAuth exchange, uploads, the login screen) reads `MJAPI_URI` from the environment you already pass to `MJExplorerAppModule.forRoot()`; no other change is needed. Skipping this step does not break sign-in. The provider list and the Login Studio design just fall back to the compiled defaults.

  Telephony media WebSocket URLs (`/telephony/*/media`) and `/realtime-proxy` do not move.

- b1e628e: Removes the legacy pre-`mjButton` button system from the Explorer global stylesheet (`_common.scss`): `.mj-btn-primary`, `.mj-btn-secondary`, `.mj-btn-ghost`, `.mj-btn-icon-only`, `.mj-btn-sm`, `.mj-btn-lg`, and the `.mj-btn-icon` child rule, plus two viewport overrides of `.mj-btn`. Buttons use `mjButton` with `variant`/`size` inputs, or the BEM classes `mj-btn mj-btn--<variant> mj-btn--<size>` where a directive cannot be applied. Class-for-class: `mj-btn-primary` → `mj-btn--primary`; `mj-btn-secondary` (transparent, brand border) → `mj-btn--outline`; `mj-btn-ghost` → `mj-btn--flat`; `mj-btn-icon-only` → `mj-btn--icon`; `mj-btn-sm` → `mj-btn--sm`; `mj-btn-lg` → `mj-btn--lg`. Also removes the dead Kendo-era icon-card and skip-icon rule sets (`.mj-icon-card*`, `.mj-card-icon*`, `.mj-card-actions`, `.skip-icon*`, every `.k-*` selector) and tokenizes the stylesheet's remaining hardcoded colors; the modal backdrop now uses `--mj-bg-overlay`. The Files grid's row action buttons now use `mj-btn--flat mj-btn--sm` instead of the undefined `mj-btn-flat mj-btn-sm`. Apps that consume `@memberjunction/ng-explorer-app/dist/styles.scss` and still write any removed class in a template should migrate to `mjButton`. Follow-ups landed in the same change: the parallel single-dash `.mj-btn-*` selectors in `_shared-patterns.scss` and explorer-settings are gone (explorer-settings' unused `_md3-shared.css` is deleted outright); the consumer-less `.mj-modal-overlay` / `.mj-modal` / `.mj-modal-sm..xl` / `.mj-modal-close` / `.mj-modal-confirm*` / `.mj-modal-loading*` rules are removed while `.mj-modal-header/-body/-footer` stay; the Files grid drops its unreachable `.grid-action-btn` / `.action-buttons` component CSS; and the two leftover Kendo drawer `querySelector` calls in the Explorer shell and `MJInitializationService.NavigateToInitialRoute` are removed (a bare `/` initial path is left to the router's default route, which is what already happened).
- Updated dependencies [0d81c53]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [39b35f1]
- Updated dependencies [3080e83]
- Updated dependencies [c159e2f]
- Updated dependencies [29129bd]
- Updated dependencies [db39145]
- Updated dependencies [95c7682]
- Updated dependencies [b14c72f]
- Updated dependencies [5e4205c]
- Updated dependencies [0cc6b08]
- Updated dependencies [81aea34]
- Updated dependencies [ac9b00b]
- Updated dependencies [b4e2ceb]
- Updated dependencies [9898079]
- Updated dependencies [189b702]
- Updated dependencies [5465489]
- Updated dependencies [83486cf]
- Updated dependencies [c6b4b85]
- Updated dependencies [d29b5c2]
- Updated dependencies [c30593a]
- Updated dependencies [c7418dc]
- Updated dependencies [0ab85d7]
- Updated dependencies [0c634ba]
- Updated dependencies [223669e]
- Updated dependencies [2274f42]
- Updated dependencies [35ed364]
- Updated dependencies [5fed75a]
- Updated dependencies [1cb1d52]
- Updated dependencies [542795b]
- Updated dependencies [db39145]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [fcc3f03]
- Updated dependencies [1214eca]
- Updated dependencies [7e72c86]
- Updated dependencies [130cc7e]
- Updated dependencies [0cc6b08]
- Updated dependencies [5fed75a]
- Updated dependencies [ce758af]
- Updated dependencies [2a7a098]
- Updated dependencies [8420f36]
- Updated dependencies [72dd65c]
- Updated dependencies [7fb8598]
- Updated dependencies [b1e628e]
- Updated dependencies [1d29837]
- Updated dependencies [8c120db]
- Updated dependencies [3ab85f9]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [c7d1170]
- Updated dependencies [a750fa5]
- Updated dependencies [5f707d1]
- Updated dependencies [d1b1958]
- Updated dependencies [e1f2583]
- Updated dependencies [03c085c]
- Updated dependencies [0bee327]
- Updated dependencies [dc38250]
  - @memberjunction/core-entities@6.2.0-edge.5
  - @memberjunction/ng-core-entity-forms@6.2.0-edge.5
  - @memberjunction/ai-core-plus@6.2.0-edge.5
  - @memberjunction/actions-base@6.2.0-edge.5
  - @memberjunction/ai-engine-base@6.2.0-edge.5
  - @memberjunction/ng-conversations@6.2.0-edge.5
  - @memberjunction/ng-explorer-core@6.2.0-edge.5
  - @memberjunction/core@6.2.0-edge.5
  - @memberjunction/graphql-dataprovider@6.2.0-edge.5
  - @memberjunction/ng-auth-services@6.2.0-edge.5
  - @memberjunction/ng-file-storage@6.2.0-edge.5
  - @memberjunction/ng-dashboards@6.2.0-edge.5
  - @memberjunction/communication-types@6.2.0-edge.5
  - @memberjunction/ng-shared@6.2.0-edge.5
  - @memberjunction/ng-entity-viewer@6.2.0-edge.5
  - @memberjunction/feature-pipelines@6.2.0-edge.5
  - @memberjunction/ng-entity-action-ux@6.2.0-edge.5
  - @memberjunction/ai-realtime-client@6.2.0-edge.5
  - @memberjunction/ng-explorer-settings@6.2.0-edge.5
  - @memberjunction/ng-dashboard-viewer@6.2.0-edge.5
  - @memberjunction/ai-vectors-memory@6.2.0-edge.5
  - @memberjunction/tag-engine-base@6.2.0-edge.5
  - @memberjunction/ng-artifacts@6.2.0-edge.5
  - @memberjunction/ng-clustering@6.2.0-edge.5
  - @memberjunction/entity-communications-base@6.2.0-edge.5
  - @memberjunction/rubrics-base@6.2.0-edge.5

## 6.2.0-edge.4

### Minor Changes

- 7384dd6: Conversation forks: a conversation is Main (the messages with no branch) plus forks (`MJ: Conversation Branches`). A fork starts at a message and shows as a chip under it (kind icon, up to three avatars, message count, name, last activity); it opens as a full view where the inherited history sits faded behind a dashed rail, up to a fork marker, and the fork's own messages behind a solid rail. "Fork from here" on one of your own messages opens a new fork that replaces that message at once (it starts from the message before it, the composer starts with the message's text, the fork is created on the first send and named from that message, and leaving without sending creates nothing), Edit ("Save as fork"; the original message stays) and Regenerate (the first answer stays) each start a fork. A Forks button lists every fork, nested under its parent, with All and Mine filters. Everyone who can see a conversation sees its forks and who started each one. What a person is looking at is per person and in memory; nothing about the view is stored on the conversation, and changing the view ends an active voice session.
  - New entity `MJ: Conversation Branches` with `Kind` (Fork, Edit, Regenerate; default Fork), `SourceDetailID` and `UserID`; new columns `ConversationDetail.BranchID` and `ConversationDetail.ReplacedAt` (migration, so `minor`).
  - New authorization `Conversations: Fork`, granted to the UI role. The server refuses to create a fork for a person without it; deny it to a role to turn forking off for that role's members. Each person can also switch forking off in My Profile ("Fork when I edit or regenerate"; user setting `mj.conversations.forking.v1`).
  - When forking is off for a person, Edit and Regenerate change the latest turn in place: Regenerate (latest answer) and "Save and resend" (latest user message) hide the current answer and run the agent again; earlier user messages can still be edited ("Save", shown as edited). A replaced answer keeps its row (`ReplacedAt` and `HiddenToUser` set) and is left out of the chat, export, pins, the mobile transcript, rubric subjects, the returning-visitor recap and every agent context read (`ConversationEngine.LiveRowsFilter` and `IsReplacedRow`). A turn a fork depends on is not changed in place.
  - Every writer sets `BranchID` itself (null is Main): the composer and its agent turns, `AgentRunner`, the task-graph deliverer, an agent request resumed from the Agent Requests dashboard or API (the fork of the message that started the run) and realtime transcripts (a voice session's fork is fixed when it starts). The server no longer stamps it and refuses a `BranchID` that names a fork of another conversation.
  - A fork that still has its own messages or child forks cannot be deleted on its own (its messages would move into Main); deleting the conversation deletes its forks and messages.
  - `ConversationEngine` gains `CreateFork`, `ForkPointFrom`, `EditForkPoint`, `RegenerateForkPoint`, `SourceRowsFilter`, `BuildForkSummaries`, `LoadForkSummaries`, `ForkDisplayName`, `LiveRowsFilter` and `IsReplacedRow`.
  - **Removed public Angular API** (the ParentID-based thread panel; a host app that binds any of these must drop the binding): `ConversationChatAreaComponent`'s `ThreadId` input and `ThreadOpened`/`ThreadClosed` outputs; the `ThreadPanelComponent` export; `ConversationWorkspaceComponent`'s `OpenThread`, `CloseThread` and `SelectedThreadId`; `ChatConversationsResource`'s `SelectedThreadId`, `OnThreadOpened` and `OnThreadClosed`; `MessageListComponent`'s `ReplyInThread` and `ViewThread` outputs. Their deprecated camelCase aliases (`threadId`, `threadOpened`, `threadClosed`, `openThread`, `closeThread`, `selectedThreadId`, `onThreadOpened`, `onThreadClosed`, `replyInThread`, `viewThread`) are removed with them.

  Message-anchored scope: every reader of one conversation reads one path through `ConversationScope` (`LoadScope`, `TrunkScope`, `ScopeFilter`, `ScopeSubquery`, `IsInScope`, `FilterToScope`, `ArtifactVersionScopeFilter`): the open view in the chat (window, pins, artifacts, agent polling, export, voice start), and Main for the mobile app, the realtime widget, meeting transcripts, the conversation overview, rubric subjects and the returning-visitor recap. Artifact history is path-aware: the viewer takes a `Scope` input and lists only the versions a message on the path links (any direction) or that no message links, labels a gap as `v4 · from v2`, and falls back to the newest visible version with a notice. Search results carry the fork of each hit; opening one opens that fork, or Main. Skip requests carry `conversationBranchID` from the reply's fork, so Skip Brain keeps one mirror record per path.

- 6dc3aa9: feat(explorer): Dashboards is its own application

  Dashboards move out of Data Explorer into a first-class Dashboards app, and Home, the command palette and recents reach them directly. There is no schema change: the new application is metadata, shipped in the release's metadata sync.
  - **Dashboards app** (`metadata/applications/.dashboards-application.json`: App Switcher navigation, default for new users) with two pages. **Library**, the default page, lists every dashboard the user can see in one flat list: favorites first, then the dashboards the user opened last, then the rest by last update. Its rail has the Library filters (All dashboards, My dashboards, Shared with me, Favorites, Recently opened) and the category tree with an Uncategorized list; a category shows as a folder. A card shows the dashboard's screenshot (else a miniature of its layout, and "Not set up yet" for a dashboard with no parts), its owner ("You", else the owner's name), a Shared marker, its category and its last update, and a star that adds or removes a favorite. **Categories** shows the category tree with counts, creates categories, and deletes empty ones that the user owns after a confirm. New dashboard asks for a name first, and Cancel creates nothing. Existing users get the app once, automatically, the next time Home loads; a user who later removes it keeps it removed. `@memberjunction/ng-bootstrap` registers the new Categories page class.
  - **Data Explorer** keeps Data and Queries. A dismissible banner on the Data tab points to the Dashboards app (`DataExplorerDashboardComponent` adds `ShowDashboardsMovedBanner`, `DismissDashboardsMovedBanner()` and `OpenDashboardsApp()`). For a user who has the Dashboards app, a link to Data Explorer's old Dashboards page (`/app/data-explorer/Dashboards`, query params kept) and an old Home pin to that page open the Library, and a saved workspace tab of that page becomes a Library tab (or gives way to an open Library tab) when the workspace loads or the user's apps change.
  - **A dashboard opens in a workspace tab**, titled with the dashboard's name. Like any link, it replaces the current preview tab, so Back returns to the page it replaced (for example Home, a Dashboards app page or another dashboard) and Forward shows the dashboard again; Shift-click opens it in a separate tab, and so does a Ctrl or Cmd click on the Library list. A dashboard opened from a Dashboards app page is a tab of that app, so the app's header and pages stay in view; one opened from anywhere else (the command palette, recents, Home's Quick Access, a pinned Code dashboard) is a tab of Home. A new dashboard, and a card's Edit action, open the dashboard in edit mode.
  - **Viewing and editing a dashboard.** The dashboard tab and Home show a Config dashboard in one editor. Its header shows the name and description, a Shared marker and the Favorite star; in the tab it also has the AI assistant toggle, a Share button and an Add to menu (Pin card, Share). Edit enters edit mode: name and description fields, an Editing badge, and Add part, Save and Cancel. Parts are MJ-styled tabs in tab groups, with a menu for the tabs that do not fit. In edit mode each tab group's header has Edit part and Remove for its active part, and a tab can be dragged to an edge to put parts side by side; in view mode tabs do not move. Add part and Edit part open one part dialog: the part type tiles, the type's source settings, a title that defaults to the source's name, and for a query its parameter controls and a refresh interval of 30, 60, 300 or 600 seconds; Edit part cannot change a part's type. Remove asks first and says that the view, query, artifact or page itself is kept. An empty dashboard offers Add part, also in view mode, to a user who can edit it. Save stores the changes and Cancel discards them. A dashboard that is not being edited reloads when it is saved elsewhere, Edit starts from the latest saved layout, and Save asks first when the dashboard was saved elsewhere after the edit began. Each Save also stores a small screenshot of the dashboard in `MJ: Dashboards.Thumbnail`, for the dashboard cards.
  - **Home** stays a launcher: a greeting, Pinned and My applications. The Pinned header has Add Pin, a **Dashboards** switcher (`mj-home-dashboard-switcher`, internal to `CoreDashboardsModule`) and Edit. The switcher filters the pinned Config dashboards and offers Home, New dashboard and Manage pins; its `HeadingLevel` input (`1`, `2` or `null`) puts the trigger of its title look, not its menu, in an `h1` or `h2`, and Home's dashboard view uses `1`. A pinned Config dashboard opens full size inside Home (`?dashboard=<id>`, so links, Back and Forward work) in the same editor, with a breadcrumb and the switcher as its title: the user edits it in place, Open in Dashboards opens it in the Dashboards app, and leaving it with unsaved changes asks first. Quick Access is hidden while a dashboard shows. New dashboard asks for a name, pins the new dashboard and opens it in Home in edit mode. A dashboard pin shows its dashboard's name, and renaming the pin renames the dashboard for a user who can edit it; other pins keep their own names. Pin cards show an icon tile for every pin except Action pins, app cards drop their nav chips, and the pin options menu works from the keyboard. The Pinned section collapses, and Home remembers the choice for each user (`HomeApp.PinnedCollapsed`).
  - **`mj-accordion-panel`** (`@memberjunction/ng-ui-components`): `Bare` now also drops the body fill and the row hover fill; on a device that can hover, pointing at the title or chevron gives both the brand color. A new `HeadingLevel` input wraps the toggle in a heading. Fix: the toggle's keyboard focus ring is drawn inside the header, so the panel no longer clips it; on a brand-colored header (the `primary` Variant, and the open sections of the Queries and Templates forms in `@memberjunction/ng-core-entity-forms`) the ring uses the inverse text color.
  - **The command palette** lists matching dashboards (by name, description or category) in a Dashboards group; Enter opens the dashboard in place of the preview tab (Shift-click on a row opens a separate tab). `OmnibarNavPayload` (`@memberjunction/ng-explorer-core`) gains a `dashboard` kind.
  - **Recents include dashboards.** Opening one logs `MJ: Dashboards` access, and `RecentAccessService` maps prefixed entity names with the new `ResourceTypeForEntity` and its `RecentResourceType` type (`@memberjunction/ng-shared-generic`).
  - **`mj-dashboard-browser`** (`@memberjunction/ng-dashboard-viewer`) gains `[FlatMode]`: one flat list of every dashboard it is given, with no folder scoping. Outside selection mode, a Shift, Ctrl or Cmd click on a dashboard now opens it with `OpenInNewTab: true` instead of selecting it; in selection mode those clicks still select, and a Shift range starts from the last dashboard clicked in selection mode. Its cards are the new `mj-dashboard-card`, filled by the new inputs `FavoriteIds`, `ShowFavorites` and `OwnerLabels`; `FlatEmptyIcon`, `FlatEmptyTitle`, `FlatEmptyMessage` and `FlatEmptyWelcome` set the empty state of a flat list, and the new `DashboardFavoriteToggle` output (`DashboardFavoriteToggleEvent`) reports a star click. Its template uses the new public members `IsFavorite()`, `OnToggleFavorite()`, `OwnerLabel()`, `CardCategoryPath()` and `ShowWelcome`. Delete, from a card, a list row or the selection toolbar, asks first through the shared `MJConfirmService` and then emits `DashboardDelete`, so the host does not ask again. `OnDeleteDashboard()` and `OnDeleteSelected()` return a `Promise`, `OnEditDashboard()` and `OnDeleteDashboard()` take the click event as an optional argument, and `ShowDeleteConfirm`, `DashboardsPendingDelete`, `ConfirmDelete()` and `CloseDeleteConfirm()` are removed. The constructor takes `MJConfirmService` (root-provided), so a subclass or a direct `new` must pass it.
  - **`mj-dashboard-card`** (`DashboardCardComponent`, `@memberjunction/ng-dashboard-viewer`) is one dashboard as a presentational card, with `DashboardCardClickEvent` and the helpers `IsDashboardNotSetUp()`, `FormatDashboardDate()` and `DashboardCategoryPath()`. The package also adds `mj-dashboard-layout-preview`, a miniature of a dashboard's saved panel layout: `DashboardLayoutPreviewComponent`, `DashboardLayoutPreviewNodeComponent`, and `BuildDashboardLayoutPreview()` with its types `DashboardLayoutPreviewNode`, `DashboardLayoutPreviewGroup` and `DashboardLayoutPreviewPanel`.
  - **`mj-dashboard-viewer`** (`@memberjunction/ng-dashboard-viewer`) gains `HasNewerSavedLayout()`, `ReloadFromSaved()` and `UseSavedCopy()`: they compare with and show the dashboard's saved layout, and take a new copy of the dashboard without rebuilding. A new `CanEdit` input offers Add part on an empty dashboard in view mode. In edit mode, the Edit part and Remove buttons of each tab group ask the host through `PanelInteraction` (`configure-part-requested`, `remove-part-requested`), and the remove request carries `partTypeName`; edit mode draws no title bar above each part. `RemovePartConfirmOptions()` builds the Remove part confirm for `MJConfirmService.ConfirmDelete`. `GoldenLayoutWrapperService.OnStackAction` emits a `StackActionEvent` (a `StackAction`, `'edit'` or `'remove'`, and the active part's `PanelId`) in edit mode. The wrapper writes `DASHBOARD_STACK_HEADER_HEIGHT` (44) and `DASHBOARD_TAB_CONTROL_OFFSET` (78) into every layout it loads, so the layouts it saves carry them. Tabs can be dragged only in edit mode, and the keyboard reaches each tab (a tab list with `aria-selected`).
  - **Part and name dialogs** (`@memberjunction/ng-dashboard-viewer`): `DashboardPartDialogComponent` (`mj-dashboard-part-dialog`, with `DashboardPartDialogMode`, `DashboardPartDialogResult` and `QUERY_REFRESH_SECONDS`) adds or edits a part in one `mj-dialog`, and the new `BaseConfigPanel.ShowCommonFields` input (default `true`) lets it hide a settings panel's own title and query fields. The standalone `DashboardNameDialogComponent` (`mj-dashboard-name-dialog`, with `DASHBOARD_NAME_MAX_LENGTH`) asks for a new dashboard's name and stays open while the host creates it.
  - **Deprecated in `@memberjunction/ng-dashboard-viewer`** (still exported and working): `AddPanelDialogComponent` and `EditPartDialogComponent` (use `DashboardPartDialogComponent`); `AddPanelResult`, now a type alias of `DashboardPartDialogResult`, and `EditPartDialogResult`, now `DashboardPartDialogResult` without `PartType`; and `ConfirmDialogComponent` and `ConfirmDialogType` (use `MJConfirmService`, `MJConfirmDialogComponent` and `MJConfirmDialogType` from `@memberjunction/ng-ui-components`). The dashboard tab's two Dashboard Studio confirms still render `ConfirmDialogComponent`.
  - **`mj-dashboard-editor`** (`DashboardEditorComponent`, `@memberjunction/ng-dashboards`, declared and exported by `CoreDashboardsModule`) is that editor. A host sets `DashboardId` (and optionally `TitleTemplate`, `ShowOpenInDashboards`, `ShowFavorite`, `BodyStyle` and `StartInEditMode`, two-way with `StartInEditModeChange`), puts its own buttons in the `[headerTools]` and `[viewActions]` slots, and handles `Loaded`, `LoadFailed`, `EditingChange`, `Saved`, `NameChanged`, `ConfigChanged`, `ReloadedFromSaved`, `FavoriteChange`, `NavigationRequested` and `OpenInDashboardsRequested`. A host can read the state `Dashboard`, `Viewer`, `BodyElement`, `IsEditing`, `IsSaving`, `EditingName`, `EditingDescription`, `Permissions`, `CanEdit`, `PartTypes`, `IsSharedWithUser`, `IsFavorite`, `HasUnsavedChanges`, `PartDialogMode`, `EditPartPanel` and `IsFill`, and call `EnterEditMode()`, `ToggleEditMode()`, `CancelEdit()`, `SaveDashboard()`, `Save()`, `ToggleFavorite()`, `RefreshPermissions()`, `OpenAddPartDialog()`, `OnPartDialogSaved()`, `ClosePartDialog()` and `OnNameBlur()`. The package also exports `DashboardViewerFactory` (`Create()`), `DashboardEditorBodyStyle`, `DashboardEditorLoadError`, `DashboardSaveOverrides`, `DashboardEditorTitleContext` and `DASHBOARD_SAVE_IN_PROGRESS`.
  - **More in `@memberjunction/ng-dashboards`:** `DashboardsCategoriesResourceComponent` (the Categories page, with `LoadDashboardsCategoriesResource()`) and the Dashboards app helpers `DASHBOARDS_APP_NAME`, `DASHBOARDS_LIBRARY_NAV_ITEM`, `FindDashboardsApp()`, `DashboardsAppOpenOptions()`, `DashboardNameMaxLength()`, `CreateBlankDashboard(md, name, categoryId?)`, `AutoInstallDashboardsApp()` and `EnsureDashboardsApp()`.
  - **`DashboardBrowserResourceComponent`** (`@memberjunction/ng-dashboards`) is the Library page; its tab is titled Library. It adds `LibraryFilter`, `LibraryCounts`, `VisibleDashboards`, `IsFlatView`, `EmptyState`, `FavoriteIds`, `OwnerLabels` and `OnDashboardFavoriteToggle()`; the rail's `RailSections`, `RailActiveId`, `RailCollapsed`, `RailExpandedIds`, `OnRailItemClicked()`, `OnRailItemToggled()` and `OnRailCollapsedChange()`; and the name dialog's `ShowNewDashboardDialog`, `IsCreatingDashboard`, `NewDashboardNameMaxLength`, `OpenNewDashboardDialog()`, `OnNewDashboardNamed()` and `OnNewDashboardCancelled()`. `CreateDashboard()` and `createDashboard()` are deprecated: they open the name dialog and no longer create a dashboard themselves. The Library no longer shows or edits a dashboard itself (a click opens the dashboard's tab), so these members and their camelCase aliases are removed: the in-page viewer (`Mode`, `SelectedDashboard`, `DashboardViewer`, `SelectedDashboardPermissions`, `OpenDashboard()`, `EditDashboard()`, `BackToList()`, `OnNavigationRequested()`, `OnPanelInteraction()`, `OnBreadcrumbNavigate()`), edit mode (`ToggleEditMode()`, `SaveDashboard()`, `CancelEdit()`, `EditingName`, `EditingDescription`, `OnNameBlur()`), the add part dialog (`OpenAddPartDialog()`, `ShowAddPanelDialog`, `OnPanelAdded()`, `OnAddPanelCancelled()`), the part settings dialog (`ShowConfigDialog`, `ConfigDialogPanel`, `ConfigDialogPartType`, `ConfigDialogClass`, `OpenConfigDialog()`, `OnConfigDialogSaved()`, `OnConfigDialogCancelled()`), the remove confirm (`ShowConfirmDialog`, `ConfirmPanelId`, `ConfirmPanelTitle`, `OpenRemoveConfirmDialog()`, `OnRemoveConfirmed()`, `OnRemoveCancelled()`) and the share dialog (`ShowShareDialog`, `OpenShareDialog()`, `CloseShareDialog()`, `OnShareDialogResult()`). `openInNewTab()` is removed too.
  - **`HomeDashboardComponent`** (`@memberjunction/ng-dashboards`) adds the methods `OpenDashboardInHome()`, `GoHome()`, `OnSwitcherPick()`, `ManagePins()`, `OpenNewDashboardDialog()`, `OnNewDashboardNamed()`, `OnNewDashboardCancelled()`, `OpenDashboardInDashboardsApp()`, `PinName()`, `OnPinNameEnter()`, `OnPinMenuKeydown()`, `OnPinnedExpandedChange()`, `OnDashboardNavigationRequested()`, `OnDashboardEditingChange()`, `OnDashboardSaved()`, `OnDashboardViewLoaded()` and `OnDashboardViewLoadFailed()`, and the state `CurrentDashboard`, `CurrentDashboardId`, `CurrentDashboardName`, `DashboardStartsInEditMode`, `IsDashboardEditing`, `PinnedDashboards`, `PinnedExpanded`, `ShowOverview` (false while a dashboard shows), `ShowDashboardView`, `ShowQuickAccess`, `ShowNewDashboardDialog`, `IsCreatingDashboard`, `NewDashboardNameMaxLength`, `PinSections`, `GreetingName`, `PinMenuGroupLabelId` and `PinMenuMaxHeight`. Its `IsEditing()` is true while that dashboard is being edited, and `CurrentUser` has an optional `FirstName`.
  - **`DashboardResource`** (`@memberjunction/ng-explorer-core`, the dashboard tab) shows a Config dashboard in `mj-dashboard-editor`. It adds `ConfigDashboardId`, `CanShare`, `IsPinnedToHome` and `PinToHome()`, and the editor event handlers `OnEditorLoaded()`, `OnEditorLoadFailed()`, `OnEditorEditingChange()`, `OnEditorNameChanged()`, `OnEditorConfigChanged()`, `OnEditorReloaded()`, `OnEditorFavoriteChange()` and `OnEditorNavigationRequested()`. `ToggleEditMode()`, `CancelEdit()`, `SaveDashboard()`, `OpenAddPartDialog()`, `EditingName`, `EditingDescription` and `DashboardPermissions`, and their camelCase aliases, are deprecated and call the editor. `ConfigDashboard`, `IsEditMode` and `DashboardPermissions` are read-only, and the `configDashboard`, `isEditMode` and `dashboardPermissions` setters are removed, so a subclass that writes them no longer compiles. Before a dashboard loads, `DashboardPermissions` allows nothing.
  - **New in `@memberjunction/ng-shared`:** `DashboardFavoritesService` (dashboard favorites in `MJ: User Favorites`, with `IsDashboardEntity()` and `DashboardFavoriteIds()`); `BuildDashboardPinInput()` and `DASHBOARD_PIN_RESOURCE_TYPE`, the Home pin that the dashboard tab and Home store for a dashboard; and `MOVED_NAV_ITEMS` with `MovedNavItem`, `FindMovedNavItem()`, `FindMovedNavItemApp()`, `ResolveMovedNavItem()`, `MovedNavItemApp` and `ResolvedMovedNavItem`. `NavigationService.SwitchToApp` opens a moved nav item in its new app, and the new `NavigationService.RetargetMovedNavItemTabs()` and `WatchMovedNavItemTabs()` move the saved tabs of a moved nav item. `HomeAppPinService` matches a dashboard pin by its `dashboardId` or `recordId`, in any letter case, and `CaptureThumbnail()` takes an optional timeout.
  - **`NavigationService.OpenDashboard` options** (`DashboardNavigationOptions`, `@memberjunction/ng-shared`): `applicationId` names the application the dashboard's tab belongs to (default: Home), and `openInEditMode` opens the dashboard in edit mode on the usual tab path (no forced new tab): the tab it opens in (the replaced preview tab, or a new tab) starts in edit mode, and a tab already open for the dashboard is focused and enters edit mode. The tab's component is also told through `DashboardEditModeRequested$`. The tab takes the request once with `TakeDashboardEditModeRequest(tabId, dashboardId, applicationId)`; the application check keeps a cached component of the same dashboard from another application's tab from taking it.
  - **Agent context:** the Library, the Categories page, the dashboard tab and Home report their state to the agent. The Library reports its filter with per-filter counts (`LibraryCounts`) and the dashboards opened last (`RecentlyOpenedNames`), and Categories opens a category in the Library (`OpenCategoryInLibrary`). Home reports its view (`HomeView`: Overview or Dashboard), the dashboard it shows (`CurrentDashboardName`, `CurrentDashboardID`, `IsEditingDashboard`) and the pinned dashboards the switcher lists (`PinnedDashboardNames`, plus `PinnedDashboardNameCount` when the list is capped). Home's new `SwitchHomeDashboard` tool shows a pinned dashboard by name or id, or the overview for "Home", and asks the user first when the open dashboard has unsaved changes; `OpenPin` opens a pinned Config dashboard inside Home and leaves pin edit mode. The tools of the Library, Categories and Home read, search, filter or navigate; none creates, renames, edits, shares or deletes a dashboard or a category. The dashboard tab reports the open dashboard; its read tools read it, and its Dashboard Studio tools ask the user before a save or a pin.
  - **Fix: saving a dashboard no longer reloads its tab in a loop.** The save froze the page, because each tab reload started the next one. The dashboard tab now reports a save as the dashboard's new name (the tab keeps its dashboard id and takes the saved name as its title), not as a record save, which rewrote the component's record id to `ID|<uuid>`. The tab container's reload check also accepts that form: the new `TabContainerComponent.IsSameRecordId` treats a single-field URL segment and its bare value as the same record. The loop was already on `next`.
  - **Fix: `mj-dashboard-viewer` (`@memberjunction/ng-dashboard-viewer`) fills its box in a scaled host.** The viewer sizes Golden Layout to the layout container's layout size (`offsetWidth` / `offsetHeight`, which Golden Layout also reads when it resizes with the container), not its on-screen size, so a dashboard shown scaled (with CSS `zoom` or a transform) no longer lays out at the scaled size and leaves an empty band.
  - **Fix: the panels of a dashboard in a tab no longer grow from zero height after Edit or Save.** The shell's stack animation now applies only to the shell's own layouts.
  - **Fix: a dashboard loaded into DashboardEngine's cache (or any `MJ: Dashboards` object built with `GetEntityObject()` then `LoadFromData()`) now has the loaded values as its old values.** Before, its `UIConfigDetails` and `UserID` kept the defaults of a new dashboard. That made a clean dashboard look changed and made `Revert()` put back the defaults.

### Patch Changes

- 91be34f: Gemini Live on Gemini Enterprise (Vertex AI): a server driver and a browser driver. `GeminiEnterpriseRealtime` (`@memberjunction/ai-vertex`) reads `AI_VENDOR_API_KEY__GeminiEnterpriseRealtime` (or a run's key), a JSON string in the shapes `VertexLLM` takes: an inline service account, a key-file path (environment key only), or neither for Application Default Credentials. A client-direct session goes through MJAPI's realtime relay: the mint issues one relay session per call, whose policy writes the Live setup from the connect config and adds a `google-auth-library` bearer token (scope `cloud-platform`) on each upstream open, never at the mint. The browser gets the relay URL, with the ticket in its path, and a pact whose config holds only the response modalities and the avatar's name: no system prompt, no tools, no credential. The upstream is the Vertex AI `v1` Live socket on the location's host (`us` and `eu` on `aiplatform.<location>.rep.googleapis.com`); the mint warns when the location is not `us`, `eu` or `us-central1`. A bridged session uses `@google/genai` in Vertex mode, audio only. The constructor never throws; a key that cannot be read fails the session with a reason that quotes none of it. `GeminiEnterpriseRealtimeClient` (`'gemini-enterprise'`, `@memberjunction/ai-realtime-client`) runs the web SDK in Vertex mode against the relay URL with a placeholder API key that never leaves the page, always states its response modalities (VIDEO while it shows the avatar), and resumes on the same URL. Both Vertex drivers now read their key through shared helpers (`ParseVertexAICredentials`, `VertexKeySourceOf`, `CreateVertexAuthClient`, `VertexGenAIOptions`) and build the `google-auth-library` client themselves instead of passing the deprecated `keyFile` or `credentials` options to `GoogleAuth`: an inline service account becomes a `JWT` client with the `cloud-platform` scope, and a key without credentials still uses Application Default Credentials. **Change to run-key handling in `VertexLLM`: a key may name a key file (`keyFilePath`) only when it is the driver's environment key (`AI_VENDOR_API_KEY__VertexLLM`; `AI_VENDOR_API_KEY__GeminiEnterpriseRealtime` for the realtime driver), byte for byte. A run's key (`apiKeys`), an MJ Credential (the Google Cloud Platform credential type's Key File Path) or any other key that names a key file is refused when the client is created, with an error that does not quote the path; use an inline service account (`serviceAccountJson`) or Application Default Credentials instead.** Environment keys behave as before: MJ reads the key file and builds the client for its `type` (service account, authorized user, impersonated service account, external account, GDCH). The file is now read when the client is created rather than at the first request, and its errors no longer quote the path. `GeminiRealtime` gains the protected `SessionPactFor`. The realtime runtime keeps the new client from being tree-shaken, and the server and browser class-registration manifests register the two drivers. Integration checks RD13 (the avatar from the voiced agent's persona, through the session prep) and RD14 (every realtime vendor DriverClass resolves). Nothing selects the Enterprise driver until its vendor row ships.
- Updated dependencies [96d6ec2]
- Updated dependencies [a709bb6]
- Updated dependencies [d17de94]
- Updated dependencies [c8409ce]
- Updated dependencies [51c469d]
- Updated dependencies [432cb73]
- Updated dependencies [155aa45]
- Updated dependencies [e4c355e]
- Updated dependencies [4412e85]
- Updated dependencies [6dce70c]
- Updated dependencies [6cd23e1]
- Updated dependencies [51634e7]
- Updated dependencies [1d6e3e8]
- Updated dependencies [de2dc2f]
- Updated dependencies [822ed69]
- Updated dependencies [1da00cb]
- Updated dependencies [0dbd455]
- Updated dependencies [dde482c]
- Updated dependencies [a4b23b7]
- Updated dependencies [49f26d9]
- Updated dependencies [961d529]
- Updated dependencies [7384dd6]
- Updated dependencies [88e6902]
- Updated dependencies [bb3028a]
- Updated dependencies [6dc3aa9]
- Updated dependencies [24fce37]
- Updated dependencies [c87f87a]
- Updated dependencies [0a7c255]
- Updated dependencies [d86bcbc]
- Updated dependencies [cc0814d]
- Updated dependencies [9d73096]
- Updated dependencies [1ce4217]
- Updated dependencies [b2441c3]
- Updated dependencies [7316ac3]
- Updated dependencies [91be34f]
- Updated dependencies [8ef5e86]
- Updated dependencies [596855c]
- Updated dependencies [fdf6669]
- Updated dependencies [4c682c1]
- Updated dependencies [f325baa]
- Updated dependencies [fc24fc4]
- Updated dependencies [0c68021]
- Updated dependencies [45ba6be]
- Updated dependencies [318084b]
- Updated dependencies [69bf67c]
- Updated dependencies [95e5dd9]
- Updated dependencies [efe4738]
- Updated dependencies [1403d04]
- Updated dependencies [08b3d7b]
- Updated dependencies [20650af]
- Updated dependencies [dbc3462]
- Updated dependencies [d9da1ad]
- Updated dependencies [21175fa]
- Updated dependencies [c5472d2]
- Updated dependencies [4fb501e]
- Updated dependencies [c388714]
- Updated dependencies [5a5f8d5]
- Updated dependencies [666d078]
- Updated dependencies [ae78a45]
- Updated dependencies [b2f8b5b]
- Updated dependencies [4cff918]
- Updated dependencies [dcfdda4]
- Updated dependencies [d714f25]
- Updated dependencies [989b3d0]
- Updated dependencies [4889ca0]
- Updated dependencies [ca2791b]
- Updated dependencies [1ea4085]
- Updated dependencies [975948b]
- Updated dependencies [22c9074]
- Updated dependencies [88b85fc]
- Updated dependencies [7f243eb]
- Updated dependencies [a3fcce8]
- Updated dependencies [a08ed58]
- Updated dependencies [2bc4677]
- Updated dependencies [42f8016]
- Updated dependencies [6b587b3]
- Updated dependencies [891dc77]
- Updated dependencies [98dbb78]
- Updated dependencies [0a952ee]
- Updated dependencies [ee81865]
- Updated dependencies [a70af2d]
- Updated dependencies [aee2d53]
- Updated dependencies [84fc9d4]
- Updated dependencies [038f7dc]
- Updated dependencies [87babe6]
- Updated dependencies [54cd610]
- Updated dependencies [1bed7f7]
- Updated dependencies [6328ed3]
- Updated dependencies [b6b3990]
- Updated dependencies [20d1f4a]
- Updated dependencies [f1fb411]
- Updated dependencies [f0c78c3]
- Updated dependencies [6a19f78]
- Updated dependencies [e402de5]
- Updated dependencies [74d9357]
- Updated dependencies [a5b4a72]
- Updated dependencies [d0df5a1]
- Updated dependencies [d853bf8]
- Updated dependencies [e293b68]
- Updated dependencies [44428b5]
- Updated dependencies [1b8791e]
- Updated dependencies [eee025e]
- Updated dependencies [02bb563]
- Updated dependencies [7a7ae31]
- Updated dependencies [afe9eb4]
- Updated dependencies [90829e3]
- Updated dependencies [c9e1891]
- Updated dependencies [aac148b]
- Updated dependencies [f2f6f4b]
- Updated dependencies [382b9aa]
- Updated dependencies [0a3a56a]
- Updated dependencies [7a08dc1]
- Updated dependencies [005612e]
- Updated dependencies [cf50330]
- Updated dependencies [cbddadb]
- Updated dependencies [d52f9ba]
- Updated dependencies [0e5a4cd]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [57fea6a]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
- Updated dependencies [f00d5fc]
  - @memberjunction/ai-core-plus@6.2.0-edge.4
  - @memberjunction/ng-conversations@6.2.0-edge.4
  - @memberjunction/core-entities@6.2.0-edge.4
  - @memberjunction/ai-engine-base@6.2.0-edge.4
  - @memberjunction/graphql-dataprovider@6.2.0-edge.4
  - @memberjunction/ai-realtime-client@6.2.0-edge.4
  - @memberjunction/ng-core-entity-forms@6.2.0-edge.4
  - @memberjunction/core@6.2.0-edge.4
  - @memberjunction/ng-artifacts@6.2.0-edge.4
  - @memberjunction/ng-dashboards@6.2.0-edge.4
  - @memberjunction/ng-explorer-core@6.2.0-edge.4
  - @memberjunction/ng-dashboard-viewer@6.2.0-edge.4
  - @memberjunction/ng-shared@6.2.0-edge.4
  - @memberjunction/ng-entity-viewer@6.2.0-edge.4
  - @memberjunction/ng-explorer-settings@6.2.0-edge.4
  - @memberjunction/ng-file-storage@6.2.0-edge.4
  - @memberjunction/feature-pipelines@6.2.0-edge.4
  - @memberjunction/tag-engine-base@6.2.0-edge.4
  - @memberjunction/actions-base@6.2.0-edge.4
  - @memberjunction/ng-clustering@6.2.0-edge.4
  - @memberjunction/ng-entity-action-ux@6.2.0-edge.4
  - @memberjunction/communication-types@6.2.0-edge.4
  - @memberjunction/entity-communications-base@6.2.0-edge.4
  - @memberjunction/ai-vectors-memory@6.2.0-edge.4
  - @memberjunction/ng-auth-services@6.2.0-edge.4
  - @memberjunction/rubrics-base@6.2.0-edge.4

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

- Updated dependencies [25bb295]
- Updated dependencies [dfe40a4]
- Updated dependencies [5037000]
- Updated dependencies [64f155a]
- Updated dependencies [131f3c4]
- Updated dependencies [0f04590]
- Updated dependencies [fe39606]
- Updated dependencies [41c2c08]
- Updated dependencies [29b6ec3]
- Updated dependencies [279b93e]
- Updated dependencies [5acbec6]
- Updated dependencies [66fd011]
- Updated dependencies [093e0dd]
- Updated dependencies [f41442f]
- Updated dependencies [196160a]
- Updated dependencies [bea2386]
- Updated dependencies [d046715]
- Updated dependencies [60bd774]
- Updated dependencies [35da130]
- Updated dependencies [72e082b]
- Updated dependencies [28c92e0]
- Updated dependencies [d0a8dbf]
- Updated dependencies [c8d1e70]
- Updated dependencies [fbad999]
- Updated dependencies [ec97ad4]
- Updated dependencies [b1b6d3d]
- Updated dependencies [28df136]
- Updated dependencies [49e0bd8]
  - @memberjunction/core-entities@6.2.0-edge.3
  - @memberjunction/core@6.2.0-edge.3
  - @memberjunction/graphql-dataprovider@6.2.0-edge.3
  - @memberjunction/ng-core-entity-forms@6.2.0-edge.3
  - @memberjunction/ai-vectors-memory@6.2.0-edge.3
  - @memberjunction/ai-engine-base@6.2.0-edge.3
  - @memberjunction/tag-engine-base@6.2.0-edge.3
  - @memberjunction/ng-clustering@6.2.0-edge.3
  - @memberjunction/ng-conversations@6.2.0-edge.3
  - @memberjunction/ng-dashboards@6.2.0-edge.3
  - @memberjunction/ng-entity-viewer@6.2.0-edge.3
  - @memberjunction/ng-explorer-core@6.2.0-edge.3
  - @memberjunction/ai-realtime-client@6.2.0-edge.3
  - @memberjunction/ng-shared@6.2.0-edge.3
  - @memberjunction/ai-core-plus@6.2.0-edge.3
  - @memberjunction/actions-base@6.2.0-edge.3
  - @memberjunction/ng-artifacts@6.2.0-edge.3
  - @memberjunction/feature-pipelines@6.2.0-edge.3
  - @memberjunction/ng-explorer-settings@6.2.0-edge.3
  - @memberjunction/ng-dashboard-viewer@6.2.0-edge.3
  - @memberjunction/ng-entity-action-ux@6.2.0-edge.3
  - @memberjunction/ng-file-storage@6.2.0-edge.3
  - @memberjunction/communication-types@6.2.0-edge.3
  - @memberjunction/entity-communications-base@6.2.0-edge.3
  - @memberjunction/ng-auth-services@6.2.0-edge.3
  - @memberjunction/rubrics-base@6.2.0-edge.3

## 6.2.0-edge.2

### Minor Changes

- 7e57b48: Introduce `@memberjunction/ng-record-clone`: an embeddable clone wizard (`mj-record-clone-panel`) and a slide-in wrapper (`mj-record-clone-slide-in`) built on the generic `mj-slide-panel`, plus the plan tree, values, review, progress, result and lineage-chip building blocks.
  The `ng-base-forms` record toolbar gains a built-in Clone action, enabled by `FormToolbarConfig.ShowCloneButton` and shown only for entities whose clone configuration is enabled, with `BeforeClone` and `CloneCompleted` outputs.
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

- 21f9e15: Add `ConnectGraphQLClient` for embeds that need an authenticated client without the full metadata boot (#4887). `SetupGraphQLClient` now rejects when no metadata loaded, carrying the metadata download's failure as the cause (a user with no roles still gets the no-roles screen in Explorer and Bootstrap apps); the metadata refresh-check throttle is armed only by a successful check, and a failed metadata download no longer locks out an immediate retry; a cold boot no longer re-fetches the current user. Switching credentials on the provider (for example an anonymous connection upgraded to a login) rebuilds its GraphQL client so requests carry the new identity.
- 513e608: Add pipeline type picker, capability-aware output filtering and validation, Decision-specific constraint editors, and type badges for Feature Pipelines. What each pipeline type can produce is now one rule set, shared by the server, the builder and the save check. A Decision pipeline reads enum values and descriptions from its own entity's fields only; before, it read them from any entity with a field of the same name. An enum reads field metadata only when it sets FromFieldMetadata or lists no values, and only a type that needs listed values (Decision) requires them.

  A Record Process now refuses at save an Infer pipeline its type cannot run, on both tiers and every save path, through the shared MJRecordProcessEntityExtended; the Record Process form also refuses while the builder reports errors. The builder loads and edits CaptureReasoning, and keeps Watermark. Its pickers now show the saved pipeline type, prompt, entity document, target and constraint, not the first option, and a placeholder when the saved value is not offered.

- Updated dependencies [f555162]
- Updated dependencies [043f418]
- Updated dependencies [e97d95c]
- Updated dependencies [2552b1e]
- Updated dependencies [5114c10]
- Updated dependencies [660ef45]
- Updated dependencies [21f9e15]
- Updated dependencies [75d4e8c]
- Updated dependencies [a3d6182]
- Updated dependencies [28fdf22]
- Updated dependencies [4248fb3]
- Updated dependencies [664baea]
- Updated dependencies [f3c6161]
- Updated dependencies [0adaf76]
- Updated dependencies [5ee02db]
- Updated dependencies [a9e96dd]
- Updated dependencies [513e608]
- Updated dependencies [ef43cf3]
- Updated dependencies [ea4080e]
- Updated dependencies [b44c7cf]
- Updated dependencies [a785e48]
- Updated dependencies [26c0178]
- Updated dependencies [594f2e0]
- Updated dependencies [7e57b48]
- Updated dependencies [705ab4e]
- Updated dependencies [96daca8]
- Updated dependencies [aa912ca]
- Updated dependencies [e9ab27b]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [5986939]
- Updated dependencies [8655198]
- Updated dependencies [4d647e6]
- Updated dependencies [7bcba8c]
- Updated dependencies [c35f7e5]
- Updated dependencies [bb33c77]
- Updated dependencies [369e229]
- Updated dependencies [d13cf6b]
- Updated dependencies [fb267da]
- Updated dependencies [74c5280]
- Updated dependencies [2854a2e]
- Updated dependencies [8766e99]
  - @memberjunction/ai-core-plus@6.2.0-edge.2
  - @memberjunction/ng-conversations@6.2.0-edge.2
  - @memberjunction/ng-explorer-core@6.2.0-edge.2
  - @memberjunction/core@6.2.0-edge.2
  - @memberjunction/core-entities@6.2.0-edge.2
  - @memberjunction/ng-artifacts@6.2.0-edge.2
  - @memberjunction/graphql-dataprovider@6.2.0-edge.2
  - @memberjunction/ng-entity-viewer@6.2.0-edge.2
  - @memberjunction/feature-pipelines@6.2.0-edge.2
  - @memberjunction/ng-core-entity-forms@6.2.0-edge.2
  - @memberjunction/ng-dashboards@6.2.0-edge.2
  - @memberjunction/rubrics-base@6.2.0-edge.2
  - @memberjunction/ai-engine-base@6.2.0-edge.2
  - @memberjunction/ng-shared@6.2.0-edge.2
  - @memberjunction/tag-engine-base@6.2.0-edge.2
  - @memberjunction/ai-vectors-memory@6.2.0-edge.2
  - @memberjunction/actions-base@6.2.0-edge.2
  - @memberjunction/ng-auth-services@6.2.0-edge.2
  - @memberjunction/ng-explorer-settings@6.2.0-edge.2
  - @memberjunction/ng-clustering@6.2.0-edge.2
  - @memberjunction/ng-dashboard-viewer@6.2.0-edge.2
  - @memberjunction/ng-entity-action-ux@6.2.0-edge.2
  - @memberjunction/ng-file-storage@6.2.0-edge.2
  - @memberjunction/communication-types@6.2.0-edge.2
  - @memberjunction/entity-communications-base@6.2.0-edge.2
  - @memberjunction/ai-realtime-client@6.2.0-edge.2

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

- Updated dependencies [a50948e]
- Updated dependencies [0eeb89d]
- Updated dependencies [a3539d2]
- Updated dependencies [41274aa]
- Updated dependencies [67f6c85]
- Updated dependencies [eb3a8d3]
- Updated dependencies [e1dd673]
- Updated dependencies [beacbb2]
- Updated dependencies [520bd09]
- Updated dependencies [520bd09]
- Updated dependencies [2d4bf8d]
- Updated dependencies [307da67]
- Updated dependencies [d67c8c0]
- Updated dependencies [f78fd63]
- Updated dependencies [6aa41c7]
- Updated dependencies [67f6c85]
- Updated dependencies [a7da50b]
- Updated dependencies [2cb5498]
- Updated dependencies [1d43161]
- Updated dependencies [7110019]
- Updated dependencies [87aa6e0]
- Updated dependencies [17cc774]
- Updated dependencies [80905a1]
- Updated dependencies [8a26af6]
- Updated dependencies [6b08ebf]
- Updated dependencies [9845c00]
- Updated dependencies [e2fa695]
  - @memberjunction/core-entities@6.2.0-edge.1
  - @memberjunction/ai-core-plus@6.2.0-edge.1
  - @memberjunction/ng-core-entity-forms@6.2.0-edge.1
  - @memberjunction/ng-dashboards@6.2.0-edge.1
  - @memberjunction/core@6.2.0-edge.1
  - @memberjunction/ng-entity-viewer@6.2.0-edge.1
  - @memberjunction/ng-conversations@6.2.0-edge.1
  - @memberjunction/graphql-dataprovider@6.2.0-edge.1
  - @memberjunction/actions-base@6.2.0-edge.1
  - @memberjunction/ng-explorer-core@6.2.0-edge.1
  - @memberjunction/ai-realtime-client@6.2.0-edge.1
  - @memberjunction/communication-types@6.2.0-edge.1
  - @memberjunction/ng-artifacts@6.2.0-edge.1
  - @memberjunction/ng-auth-services@6.2.0-edge.1
  - @memberjunction/ng-clustering@6.2.0-edge.1
  - @memberjunction/ng-dashboard-viewer@6.2.0-edge.1
  - @memberjunction/ng-entity-action-ux@6.2.0-edge.1
  - @memberjunction/ng-explorer-settings@6.2.0-edge.1
  - @memberjunction/ng-file-storage@6.2.0-edge.1
  - @memberjunction/ng-shared@6.2.0-edge.1
  - @memberjunction/tag-engine-base@6.2.0-edge.1
  - @memberjunction/ai-engine-base@6.2.0-edge.1
  - @memberjunction/entity-communications-base@6.2.0-edge.1
  - @memberjunction/ai-vectors-memory@6.2.0-edge.1

## 6.2.0-edge.0

### Patch Changes

- f0db019: Regenerate the class-registration manifests so `RecordProcessFormComponentExtended` and `RecordProcessFormPolicy` are wired in. Both were added with `@RegisterClassEx` in #4636 without regenerating the manifests, leaving `Build` red on `next` at the freshness gate — and, more importantly, leaving the policy eligible for tree-shaking in bundled apps, which would silently drop the Record Processes form's lead-group decoration.
- Updated dependencies [abf8778]
- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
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
- Updated dependencies [d665a6e]
- Updated dependencies [50241c8]
- Updated dependencies [6207578]
- Updated dependencies [6fd16d2]
- Updated dependencies [5df9486]
- Updated dependencies [90eea38]
- Updated dependencies [e225ece]
- Updated dependencies [c157749]
- Updated dependencies [f48dffc]
- Updated dependencies [630bb88]
- Updated dependencies [7658d68]
- Updated dependencies [44faf83]
- Updated dependencies [bfd67c6]
- Updated dependencies [575bfae]
- Updated dependencies [a17a228]
- Updated dependencies [ee1f0d9]
- Updated dependencies [2cd8411]
- Updated dependencies [3977917]
- Updated dependencies [d61b425]
- Updated dependencies [104125c]
- Updated dependencies [dc04823]
- Updated dependencies [5513c2a]
- Updated dependencies [8d1a373]
- Updated dependencies [8a5d2c0]
- Updated dependencies [e962151]
- Updated dependencies [af57e8d]
- Updated dependencies [2c590b0]
- Updated dependencies [6ab86a7]
- Updated dependencies [fc3da91]
  - @memberjunction/actions-base@6.2.0-edge.0
  - @memberjunction/core-entities@6.2.0-edge.0
  - @memberjunction/ai-core-plus@6.2.0-edge.0
  - @memberjunction/ng-conversations@6.2.0-edge.0
  - @memberjunction/core@6.2.0-edge.0
  - @memberjunction/ng-entity-viewer@6.2.0-edge.0
  - @memberjunction/ng-explorer-core@6.2.0-edge.0
  - @memberjunction/ng-core-entity-forms@6.2.0-edge.0
  - @memberjunction/ai-realtime-client@6.2.0-edge.0
  - @memberjunction/graphql-dataprovider@6.2.0-edge.0
  - @memberjunction/ng-auth-services@6.2.0-edge.0
  - @memberjunction/ng-dashboards@6.2.0-edge.0
  - @memberjunction/ng-shared@6.2.0-edge.0
  - @memberjunction/ai-engine-base@6.2.0-edge.0
  - @memberjunction/ng-explorer-settings@6.2.0-edge.0
  - @memberjunction/tag-engine-base@6.2.0-edge.0
  - @memberjunction/ng-artifacts@6.2.0-edge.0
  - @memberjunction/ng-clustering@6.2.0-edge.0
  - @memberjunction/ng-dashboard-viewer@6.2.0-edge.0
  - @memberjunction/ng-entity-action-ux@6.2.0-edge.0
  - @memberjunction/ng-file-storage@6.2.0-edge.0
  - @memberjunction/communication-types@6.2.0-edge.0
  - @memberjunction/entity-communications-base@6.2.0-edge.0
  - @memberjunction/ai-vectors-memory@6.2.0-edge.0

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

- b915983: Align the Angular toolchain on the current 21.x patch line: framework packages 21.1.3 → 21.2.22,
  CLI/builders 21.1.3 → 21.2.23, CDK 21.1.3 → 21.2.14, ng-packagr → 21.2.7, PrimeNG 21.1.1 → 21.1.9.

  This is a patch-level move inside the supported Angular 21 LTS line, not a framework migration.
  It closes every open Angular security advisory on the repository — fifteen distinct GHSAs
  (i18n and template-sanitizer XSS bypasses, service-worker header leakage and credential
  stripping, HttpTransferCache cross-request leakage, and formatDate/number-format DoS), all fixed
  in 21.2.19 or earlier — which together accounted for 438 of the 749 open Dependabot alerts.

  Every published `@memberjunction/ng-*` package's `@angular/*` peer range moves from `^21.1.3`
  (or `^21.0.0`) to `^21.2.22`, so consumers must be on at least that patch. The era-6 platform
  manifest in `release-lines.json` records the new pin; era 5 (the certified 5.51 line) is
  unchanged.

  Also moves the exact `@angular/*` runtime pins that 23 libraries carried in `dependencies`
  into caret `peerDependencies` (adding the missing peers on `ng-react`), so a consumer on any
  in-range Angular 21.2.x build gets a single Angular copy instead of a nested second runtime, and
  drops the unused `primeng` peer from `ng-base-forms` (nothing in the repo imports PrimeNG).

- b895f92: Angular DOM unit-testing — Phase 4 coverage push. Dev-only (test files + test-config/CI-gate scoping); no runtime change.

  Drives the Generic DOM-coverage ratchet (`scripts/dom-test-report.mjs … --max-none`) from **185 → 137** by writing DOM specs, in usage-ranked order, for every Generic Angular component appropriate for a DOM unit test. Highlights:
  - **Highest-leverage primitives** — `MjFormFieldComponent` (the field renderer behind ~4,000 usages) across its read/edit type matrix; the `ui-components` design system (`MJEmptyStateComponent`, the `mj-page-*` chrome family, `MJDropdown`/`MJCombobox`/`MJFilterPopover` via a new CDK-overlay test helper in `ng-test-utils`, the `mj-dialog` family, tabs, filter panel, left-nav).
  - **Form host stack** — `MjRecordFormContainer`, `MjFormToolbar`, `MjEntityFormHost`, `MjIsaRelatedPanel`, `FormPanelSlot`, `ExplorerEntityDataGrid`, `InteractiveForm`.
  - **Viewers, grids & dialogs** — `EntityDataGrid` + `QueryDataGrid` (AG-Grid chrome), `EntityViewer`, `ArtifactViewerPanel`, the ERD component family (`ERDComposite`/`MJEntityERD`/`ERDDiagram`), plus a broad set of panels/editors/dialogs across agents, artifacts, search, composer, list-management, scheduling, record-process-studio, user-routines, entity-action-ux, actions, and testing.
  - **`Angular/Bootstrap` onboarded** — the last untracked library tree gains a DOM test tier (`MJAuthShell`, `MJBootstrap`) and its own `--max-none=0` CI gate, so every shipped Angular library tree (Explorer, Generic, Bootstrap) is now gated.

  Reusable patterns established for the harder components: drive internal state before the first render (`setup`) rather than mutating post-render (unreliable under zoneless CD); stub the heavy core (AG-Grid, React bridge, SVG layout, plugin viewers) and spy async loaders so specs exercise the component's own chrome/wiring; add each component **and its injected services** to enumerated `tsconfig.spec.json` files (or AOT drops decorator metadata → NG0202).

  Deliberately **not** covered, and left at the 137 floor: five integration/e2e-tier orchestrators (`ConversationChatArea`, `MessageInput`, `RealtimeWhiteboardBoard`, `AITestHarness`, `RealtimeSessionOverlay`) — 1,800–4,600-line components with realtime/WebRTC/canvas cores or 14–30 dependencies, which belong in the browser regression suite rather than DOM units.

- 3b893b4: Regenerate the browser class-registration manifests to include MJFileFormComponentExtended so the Files custom form is not tree-shaken out of Bootstrap / BootstrapLite.
- deea1a3: Unstick the DOM unit specs that fail under the M5 joined pnpm workspace. Two physical copies of @angular/core / @codemirror/state (parent store vs MJ store) made CodeMirror throw on EditorState.create, AgGrid crash with firstCreatePass of null, angular-split inject() hit NG0203, and bootstrap constructor inject() fail the same way. The specs now skip those host libraries (toolbar-only CodeMirror init, AgGrid/as-split stubs) and bootstrap inlines Angular through Vite so Analog and TestBed share one copy.
- 8d0d45a: build: declare dependencies that npm's hoisting was silently supplying, as part of the monorepo's cutover to pnpm.

  Under npm, a package could import a module it never declared and still resolve it, because npm flattens everything into the workspace-root `node_modules`. pnpm's strict, isolated linking gives a package only what it declares — so each of these was a latent bug that happened to work. They are fixed here independently of the package manager; nothing about the published API changes.

  Added declarations: `@types/mssql` (codegen-lib, sqlserver-dataprovider, testing-cli, testing-integration, react-test-harness), `@types/pg` (codegen-lib), `@types/express` (messaging-adapters, server-extensions-core), `@types/fs-extra` (codegen-lib), `@types/babel__traverse` (react-linter), `ora` (ai-cli), `glob` (react-test-harness), `tslib` (ng-bootstrap, which compiles with `importHelpers`), `@auth0/auth0-spa-js` (ng-auth-services), `@memberjunction/core-entities` + `@memberjunction/global` + `@memberjunction/aiengine` (cli), and `@memberjunction/ng-react` (ng-explorer-core, reached from a generated file).

  Two changes are more than a declaration:
  - **`@memberjunction/server`**: `@types/express` moves `^4.17.25` → `^5.0.6`. The package declares `express@^5.2.1` at runtime, so it was only compiling because hoisting supplied the v5 types that six sibling packages declare. The types now match the express it actually runs.
  - **`@memberjunction/ng-auth-services`**: `angularProviderFactory` gains an explicit `Provider[]` return type. Declaring `@auth0/auth0-spa-js` alone does not resolve TS2742 — the emitted declaration file still needed a nameable type rather than one inferred through a transitive package path.

  (A third change in this set applied to `@memberjunction/scheduled-actions-server` — dropping `@types/axios`, a deprecated stub carrying no type definitions. That package has since been removed from the workspace, so its entry is no longer part of this changeset.)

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

- 9a29da4: Retire the Workflows app; make the Flow agent form first-class.

  The Workflows app owned no storage — a workflow's WHAT is a Flow agent and there is no `Workflow` table — so it was a second list of rows the AI app already listed, fronted by a canvas that duplicated the Flow agent editor and had no Save path at all. Removed, and replaced by making the agent record answer what the app was implicitly about.

  **`@memberjunction/ng-core-entity-forms`** — the AI Agents form is now tabbed: the agent type's designer (any type declaring a `UIFormSectionKey`), Details (the existing accordion set, unchanged), and Invocations. The designer pane is hidden with CSS rather than removed from the DOM, so unsaved canvas edits and canvas viewport state survive a tab switch. The default tab is the first that exists, so a Flow agent opens on its diagram.

  **`@memberjunction/ng-agents`** — new `<mj-agent-invocations>`: a read-only index of every automated pathway that invokes an agent (Scheduled Jobs, User Routines, Entity Action bindings, Record Processes, sub-agent steps and relationships, `ExposeAsAction`). Answers "what runs this when I'm not looking?", which no surface could previously answer from the agent's side.

  **`@memberjunction/ai-core-plus`** — `AgentSpec.Status` and `AgentStep.StepType` now derive from their entity fields instead of restating them. Both had drifted: `Status` declared `'Inactive'`, which `AIAgent.Status` has never accepted, so any caller setting it wrote a value the CHECK constraint rejects; `StepType` omitted `ForEach` and `While`, making loops executable but unauthorable. `AgentStep` gains `LoopBodyType` and `Configuration`, and the action mapping fields now admit the object form that callers already pass.

  **`@memberjunction/ai-agent-manager`** — `AgentSpecSync` round-trips loop fields; new pure `ValidateLoopStep` catches a loop that saves cleanly and then iterates zero times; the Architect's status validator accepts `Disabled` rather than the invalid `Inactive`, and `WorkflowAgentWriter` maps Draft/Paused workflows to `Disabled`.

  **`@memberjunction/ai-mcp-server`** — the `List_Agents` status filter no longer offers `Inactive`, which could never match a row.

  **`@memberjunction/ng-dashboards`** — the Workflows dashboard, its module, its resource component and its `ng-task-graph-editor` dependency are removed. `mj-task-graph-editor` itself is unchanged and keeps its read-only consumers.

  The `Workflow.Draft` / `Workflow.Save` / `Workflow.Validate` Remote Operations are deliberately kept — they are the agent- and MCP-facing contract and matter more now that creation is conversational.

  A migration removes the Workflows Application row from existing databases (idempotent; a no-op on a clean install). The Architect prompt template change requires `mj sync push` to take effect.

- Updated dependencies [4273317]
- Updated dependencies [394d276]
- Updated dependencies [634aa8c]
- Updated dependencies [834f8d7]
- Updated dependencies [a987913]
- Updated dependencies [e533ce5]
- Updated dependencies [b1b24d7]
- Updated dependencies [2c826f7]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [b915983]
- Updated dependencies [b895f92]
- Updated dependencies [b895f92]
- Updated dependencies [1bced7c]
- Updated dependencies [05b4cb5]
- Updated dependencies [b7819d2]
- Updated dependencies [394d276]
- Updated dependencies [c42c0e8]
- Updated dependencies [c1fea88]
- Updated dependencies [22ec804]
- Updated dependencies [197fdf8]
- Updated dependencies [b8c2e33]
- Updated dependencies [d38845a]
- Updated dependencies [67e4c9e]
- Updated dependencies [2792d97]
- Updated dependencies [3fa1fb8]
- Updated dependencies [1a2ce13]
- Updated dependencies [0d3094c]
- Updated dependencies [241c2c1]
- Updated dependencies [255d506]
- Updated dependencies [0ec1980]
- Updated dependencies [199eb2b]
- Updated dependencies [f80bdb7]
- Updated dependencies [1940a4d]
- Updated dependencies [e7f1f88]
- Updated dependencies [07cb22e]
- Updated dependencies [deea1a3]
- Updated dependencies [1d2ffd4]
- Updated dependencies [711c208]
- Updated dependencies [e2ad3c0]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [e9c5b90]
- Updated dependencies [59def38]
- Updated dependencies [2412415]
- Updated dependencies [06ccfb2]
- Updated dependencies [9699d0e]
- Updated dependencies [394d276]
- Updated dependencies [78ea840]
- Updated dependencies [43f9133]
- Updated dependencies [469461a]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [2cc08e1]
- Updated dependencies [2d14c62]
- Updated dependencies [394d276]
- Updated dependencies [05865ea]
- Updated dependencies [c996a56]
- Updated dependencies [394d276]
- Updated dependencies [de6eb14]
- Updated dependencies [b9de989]
- Updated dependencies [38d4482]
- Updated dependencies [ea003fc]
- Updated dependencies [052b4c7]
- Updated dependencies [8ec1515]
- Updated dependencies [9a905e8]
- Updated dependencies [f5ec13b]
- Updated dependencies [50987c4]
- Updated dependencies [8de5f7e]
- Updated dependencies [c996a56]
- Updated dependencies [d907a1b]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [47930ef]
- Updated dependencies [8d880cc]
- Updated dependencies [1fa6f6b]
- Updated dependencies [cefc302]
- Updated dependencies [841e6ea]
- Updated dependencies [394d276]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [919f0c7]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [d66a26a]
- Updated dependencies [c643ba3]
- Updated dependencies [e9e9873]
- Updated dependencies [1d88e00]
- Updated dependencies [647bd71]
- Updated dependencies [34d9501]
- Updated dependencies [8288711]
- Updated dependencies [be0bdb2]
- Updated dependencies [5f33ca8]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [d26e202]
- Updated dependencies [48ff99f]
- Updated dependencies [076fa5d]
- Updated dependencies [9f73528]
- Updated dependencies [68b9cf0]
- Updated dependencies [85a8f15]
- Updated dependencies [27e4d09]
- Updated dependencies [d90a3ea]
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [8d0d45a]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [8ad04e8]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [98841bb]
- Updated dependencies [53c341c]
- Updated dependencies [2e2879e]
- Updated dependencies [394d276]
- Updated dependencies [dd6d1f0]
- Updated dependencies [9fc0e2d]
- Updated dependencies [71ccf29]
- Updated dependencies [a8710bf]
- Updated dependencies [97cbf5f]
- Updated dependencies [ceb8e46]
- Updated dependencies [b46330e]
- Updated dependencies [fccd0b2]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [e1ebab9]
- Updated dependencies [0db4f4f]
- Updated dependencies [53d256f]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [9a29da4]
- Updated dependencies [cf2484c]
- Updated dependencies [7f3c60c]
- Updated dependencies [97aefcc]
- Updated dependencies [512bb53]
- Updated dependencies [0967ba7]
- Updated dependencies [f5ec13b]
- Updated dependencies [7a630ba]
- Updated dependencies [de343b5]
- Updated dependencies [5fc861f]
- Updated dependencies [1748491]
- Updated dependencies [ea2d1da]
- Updated dependencies [4cdfdcf]
- Updated dependencies [0db6105]
- Updated dependencies [938cd9e]
- Updated dependencies [dbaa967]
- Updated dependencies [d7feeae]
- Updated dependencies [7fefca2]
- Updated dependencies [a1a8989]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
- Updated dependencies [905820a]
- Updated dependencies [394d276]
- Updated dependencies [34d19a9]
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
- Updated dependencies [394d276]
- Updated dependencies [2644a76]
- Updated dependencies [ac96bb6]
- Updated dependencies [d0eab88]
- Updated dependencies [d078c54]
- Updated dependencies [7fcdc2d]
- Updated dependencies [15319b4]
- Updated dependencies [d0a2a55]
- Updated dependencies [b46330e]
- Updated dependencies [4b1257f]
- Updated dependencies [ca4feb4]
- Updated dependencies [63ea273]
- Updated dependencies [1be0f14]
- Updated dependencies [6cd337d]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [768980d]
- Updated dependencies [1c0d586]
  - @memberjunction/ng-explorer-core@6.1.0
  - @memberjunction/ng-entity-viewer@6.1.0
  - @memberjunction/ai-core-plus@6.1.0
  - @memberjunction/ng-conversations@6.1.0
  - @memberjunction/ng-artifacts@6.1.0
  - @memberjunction/core@6.1.0
  - @memberjunction/core-entities@6.1.0
  - @memberjunction/ai-engine-base@6.1.0
  - @memberjunction/ng-core-entity-forms@6.1.0
  - @memberjunction/ng-auth-services@6.1.0
  - @memberjunction/ng-clustering@6.1.0
  - @memberjunction/ng-dashboard-viewer@6.1.0
  - @memberjunction/ng-dashboards@6.1.0
  - @memberjunction/ng-entity-action-ux@6.1.0
  - @memberjunction/ng-explorer-settings@6.1.0
  - @memberjunction/ng-file-storage@6.1.0
  - @memberjunction/ng-shared@6.1.0
  - @memberjunction/communication-types@6.1.0
  - @memberjunction/graphql-dataprovider@6.1.0
  - @memberjunction/actions-base@6.1.0
  - @memberjunction/ai-realtime-client@6.1.0
  - @memberjunction/ai-vectors-memory@6.1.0
  - @memberjunction/tag-engine-base@6.1.0
  - @memberjunction/entity-communications-base@6.1.0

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
- Updated dependencies [c996a56]
- Updated dependencies [c996a56]
- Updated dependencies [919f0c7]
- Updated dependencies [076fa5d]
- Updated dependencies [cf2484c]
- Updated dependencies [97aefcc]
- Updated dependencies [4cdfdcf]
- Updated dependencies [7fcdc2d]
  - @memberjunction/core-entities@6.1.0-edge.7
  - @memberjunction/ai-engine-base@6.1.0-edge.7
  - @memberjunction/ng-core-entity-forms@6.1.0-edge.7
  - @memberjunction/core@6.1.0-edge.7
  - @memberjunction/graphql-dataprovider@6.1.0-edge.7
  - @memberjunction/ng-dashboards@6.1.0-edge.7
  - @memberjunction/ng-entity-viewer@6.1.0-edge.7
  - @memberjunction/ng-conversations@6.1.0-edge.7
  - @memberjunction/ai-core-plus@6.1.0-edge.7
  - @memberjunction/tag-engine-base@6.1.0-edge.7
  - @memberjunction/actions-base@6.1.0-edge.7
  - @memberjunction/ng-explorer-core@6.1.0-edge.7
  - @memberjunction/ng-explorer-settings@6.1.0-edge.7
  - @memberjunction/ng-shared@6.1.0-edge.7
  - @memberjunction/ng-artifacts@6.1.0-edge.7
  - @memberjunction/ng-clustering@6.1.0-edge.7
  - @memberjunction/ng-dashboard-viewer@6.1.0-edge.7
  - @memberjunction/ng-entity-action-ux@6.1.0-edge.7
  - @memberjunction/ng-file-storage@6.1.0-edge.7
  - @memberjunction/communication-types@6.1.0-edge.7
  - @memberjunction/entity-communications-base@6.1.0-edge.7
  - @memberjunction/ai-realtime-client@6.1.0-edge.7
  - @memberjunction/ai-vectors-memory@6.1.0-edge.7
  - @memberjunction/ng-auth-services@6.1.0-edge.7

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

- b915983: Align the Angular toolchain on the current 21.x patch line: framework packages 21.1.3 → 21.2.22,
  CLI/builders 21.1.3 → 21.2.23, CDK 21.1.3 → 21.2.14, ng-packagr → 21.2.7, PrimeNG 21.1.1 → 21.1.9.

  This is a patch-level move inside the supported Angular 21 LTS line, not a framework migration.
  It closes every open Angular security advisory on the repository — fifteen distinct GHSAs
  (i18n and template-sanitizer XSS bypasses, service-worker header leakage and credential
  stripping, HttpTransferCache cross-request leakage, and formatDate/number-format DoS), all fixed
  in 21.2.19 or earlier — which together accounted for 438 of the 749 open Dependabot alerts.

  Every published `@memberjunction/ng-*` package's `@angular/*` peer range moves from `^21.1.3`
  (or `^21.0.0`) to `^21.2.22`, so consumers must be on at least that patch. The era-6 platform
  manifest in `release-lines.json` records the new pin; era 5 (the certified 5.51 line) is
  unchanged.

  Also moves the exact `@angular/*` runtime pins that 23 libraries carried in `dependencies`
  into caret `peerDependencies` (adding the missing peers on `ng-react`), so a consumer on any
  in-range Angular 21.2.x build gets a single Angular copy instead of a nested second runtime, and
  drops the unused `primeng` peer from `ng-base-forms` (nothing in the repo imports PrimeNG).

- cdd25c0: Regenerate the class-registration manifests for `AuthorizationCheckServerOperation`.

  #4185 added `AuthorizationCheckServerOperation` in `@memberjunction/core-entities`, decorated `@RegisterClass(BaseRemotableOperation, 'Authorization.Check')`, without regenerating the committed class-registration manifests. Every push to `next` since has failed the Build job's manifest freshness gate. The four bootstrap manifests now import and register the class (one more registration each), which is what `pnpm run mj:manifest` produces. Without the entry, tree-shaking can drop the operation from bundled apps and the remotable `Authorization.Check` operation silently never registers.

- Updated dependencies [634aa8c]
- Updated dependencies [2c826f7]
- Updated dependencies [b915983]
- Updated dependencies [1bced7c]
- Updated dependencies [05b4cb5]
- Updated dependencies [b7819d2]
- Updated dependencies [c1fea88]
- Updated dependencies [197fdf8]
- Updated dependencies [b8c2e33]
- Updated dependencies [d38845a]
- Updated dependencies [67e4c9e]
- Updated dependencies [0d3094c]
- Updated dependencies [241c2c1]
- Updated dependencies [0ec1980]
- Updated dependencies [e9c5b90]
- Updated dependencies [78ea840]
- Updated dependencies [43f9133]
- Updated dependencies [469461a]
- Updated dependencies [2cc08e1]
- Updated dependencies [2d14c62]
- Updated dependencies [b9de989]
- Updated dependencies [38d4482]
- Updated dependencies [8d880cc]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [e9e9873]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [9f73528]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [98841bb]
- Updated dependencies [ceb8e46]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [7f3c60c]
- Updated dependencies [512bb53]
- Updated dependencies [1748491]
- Updated dependencies [ea2d1da]
- Updated dependencies [0db6105]
- Updated dependencies [938cd9e]
- Updated dependencies [dbaa967]
- Updated dependencies [7fefca2]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
- Updated dependencies [ac96bb6]
- Updated dependencies [d0eab88]
  - @memberjunction/ai-core-plus@6.1.0-edge.6
  - @memberjunction/ng-conversations@6.1.0-edge.6
  - @memberjunction/ng-artifacts@6.1.0-edge.6
  - @memberjunction/core-entities@6.1.0-edge.6
  - @memberjunction/ng-auth-services@6.1.0-edge.6
  - @memberjunction/ng-clustering@6.1.0-edge.6
  - @memberjunction/ng-core-entity-forms@6.1.0-edge.6
  - @memberjunction/ng-dashboard-viewer@6.1.0-edge.6
  - @memberjunction/ng-dashboards@6.1.0-edge.6
  - @memberjunction/ng-entity-action-ux@6.1.0-edge.6
  - @memberjunction/ng-entity-viewer@6.1.0-edge.6
  - @memberjunction/ng-explorer-core@6.1.0-edge.6
  - @memberjunction/ng-explorer-settings@6.1.0-edge.6
  - @memberjunction/ng-file-storage@6.1.0-edge.6
  - @memberjunction/ng-shared@6.1.0-edge.6
  - @memberjunction/core@6.1.0-edge.6
  - @memberjunction/communication-types@6.1.0-edge.6
  - @memberjunction/graphql-dataprovider@6.1.0-edge.6
  - @memberjunction/ai-vectors-memory@6.1.0-edge.6
  - @memberjunction/ai-engine-base@6.1.0-edge.6
  - @memberjunction/ai-realtime-client@6.1.0-edge.6
  - @memberjunction/tag-engine-base@6.1.0-edge.6
  - @memberjunction/actions-base@6.1.0-edge.6
  - @memberjunction/entity-communications-base@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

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

- Updated dependencies [4273317]
- Updated dependencies [b1b24d7]
- Updated dependencies [c42c0e8]
- Updated dependencies [22ec804]
- Updated dependencies [3fa1fb8]
- Updated dependencies [1a2ce13]
- Updated dependencies [1940a4d]
- Updated dependencies [1d2ffd4]
- Updated dependencies [d66a26a]
- Updated dependencies [34d9501]
- Updated dependencies [5f33ca8]
- Updated dependencies [dd6d1f0]
- Updated dependencies [71ccf29]
- Updated dependencies [a8710bf]
- Updated dependencies [e1ebab9]
- Updated dependencies [5fc861f]
- Updated dependencies [d7feeae]
- Updated dependencies [905820a]
- Updated dependencies [34d19a9]
- Updated dependencies [2644a76]
  - @memberjunction/ng-explorer-core@6.1.0-edge.5
  - @memberjunction/core-entities@6.1.0-edge.5
  - @memberjunction/core@6.1.0-edge.5
  - @memberjunction/ai-core-plus@6.1.0-edge.5
  - @memberjunction/ng-conversations@6.1.0-edge.5
  - @memberjunction/ai-engine-base@6.1.0-edge.5
  - @memberjunction/ng-dashboards@6.1.0-edge.5
  - @memberjunction/ng-core-entity-forms@6.1.0-edge.5
  - @memberjunction/ng-artifacts@6.1.0-edge.5
  - @memberjunction/graphql-dataprovider@6.1.0-edge.5
  - @memberjunction/ng-shared@6.1.0-edge.5
  - @memberjunction/ng-explorer-settings@6.1.0-edge.5
  - @memberjunction/ng-dashboard-viewer@6.1.0-edge.5
  - @memberjunction/ng-entity-viewer@6.1.0-edge.5
  - @memberjunction/ng-file-storage@6.1.0-edge.5
  - @memberjunction/ai-realtime-client@6.1.0-edge.5
  - @memberjunction/tag-engine-base@6.1.0-edge.5
  - @memberjunction/actions-base@6.1.0-edge.5
  - @memberjunction/ng-clustering@6.1.0-edge.5
  - @memberjunction/ng-entity-action-ux@6.1.0-edge.5
  - @memberjunction/communication-types@6.1.0-edge.5
  - @memberjunction/entity-communications-base@6.1.0-edge.5
  - @memberjunction/ai-vectors-memory@6.1.0-edge.5
  - @memberjunction/ng-auth-services@6.1.0-edge.5

## 6.1.0-edge.4

### Minor Changes

- 00a2483: Introduces Identity Claims infrastructure in MemberJunction core for guest record claiming, account linking, and invite verification workflows (#4012).
  - Schema & Entities: Adds `IdentityClaimType` and `IdentityClaim` entities with lifecycle state transitions (`Pending`, `Claimed`, `Expired`, `Revoked`).
  - Pluggable Driver Substrate: Supports custom claim handler implementations via `BaseIdentityClaimDriver` and `@RegisterClass`.
  - Server Engine: `IdentityClaimEngineServer` handles cryptographic claim creation, SHA-256 token hashing at rest, timing-safe token verification, email notifications via MJ Communications framework with HTML escaping, configurable email providers, polymorphic entity resolution, and atomic claim redemption.

### Patch Changes

- Updated dependencies [e533ce5]
- Updated dependencies [e2ad3c0]
- Updated dependencies [de6eb14]
- Updated dependencies [1fa6f6b]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [647bd71]
- Updated dependencies [d90a3ea]
- Updated dependencies [8ad04e8]
- Updated dependencies [53c341c]
- Updated dependencies [0db4f4f]
- Updated dependencies [a1a8989]
- Updated dependencies [d078c54]
  - @memberjunction/core-entities@6.1.0-edge.4
  - @memberjunction/core@6.1.0-edge.4
  - @memberjunction/ng-core-entity-forms@6.1.0-edge.4
  - @memberjunction/ng-explorer-core@6.1.0-edge.4
  - @memberjunction/ai-engine-base@6.1.0-edge.4
  - @memberjunction/ai-core-plus@6.1.0-edge.4
  - @memberjunction/ai-realtime-client@6.1.0-edge.4
  - @memberjunction/ng-conversations@6.1.0-edge.4
  - @memberjunction/tag-engine-base@6.1.0-edge.4
  - @memberjunction/actions-base@6.1.0-edge.4
  - @memberjunction/ng-dashboards@6.1.0-edge.4
  - @memberjunction/ng-explorer-settings@6.1.0-edge.4
  - @memberjunction/ng-shared@6.1.0-edge.4
  - @memberjunction/ng-artifacts@6.1.0-edge.4
  - @memberjunction/ng-clustering@6.1.0-edge.4
  - @memberjunction/ng-dashboard-viewer@6.1.0-edge.4
  - @memberjunction/ng-entity-action-ux@6.1.0-edge.4
  - @memberjunction/ng-entity-viewer@6.1.0-edge.4
  - @memberjunction/ng-file-storage@6.1.0-edge.4
  - @memberjunction/communication-types@6.1.0-edge.4
  - @memberjunction/entity-communications-base@6.1.0-edge.4
  - @memberjunction/graphql-dataprovider@6.1.0-edge.4
  - @memberjunction/ai-vectors-memory@6.1.0-edge.4
  - @memberjunction/ng-auth-services@6.1.0-edge.4

## 6.1.0-edge.3

### Patch Changes

- 3b893b4: Regenerate the browser class-registration manifests to include MJFileFormComponentExtended so the Files custom form is not tree-shaken out of Bootstrap / BootstrapLite.
- deea1a3: Unstick the DOM unit specs that fail under the M5 joined pnpm workspace. Two physical copies of @angular/core / @codemirror/state (parent store vs MJ store) made CodeMirror throw on EditorState.create, AgGrid crash with firstCreatePass of null, angular-split inject() hit NG0203, and bootstrap constructor inject() fail the same way. The specs now skip those host libraries (toolbar-only CodeMirror init, AgGrid/as-split stubs) and bootstrap inlines Angular through Vite so Analog and TestBed share one copy.
- Updated dependencies [834f8d7]
- Updated dependencies [199eb2b]
- Updated dependencies [f80bdb7]
- Updated dependencies [e7f1f88]
- Updated dependencies [07cb22e]
- Updated dependencies [deea1a3]
- Updated dependencies [711c208]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [06ccfb2]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [05865ea]
- Updated dependencies [8ec1515]
- Updated dependencies [f5ec13b]
- Updated dependencies [50987c4]
- Updated dependencies [d907a1b]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [47930ef]
- Updated dependencies [cefc302]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [c643ba3]
- Updated dependencies [be0bdb2]
- Updated dependencies [68b9cf0]
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [2e2879e]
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
- Updated dependencies [b46330e]
- Updated dependencies [4b1257f]
- Updated dependencies [63ea273]
- Updated dependencies [1be0f14]
- Updated dependencies [6cd337d]
  - @memberjunction/core@6.1.0-edge.3
  - @memberjunction/core-entities@6.1.0-edge.3
  - @memberjunction/ai-core-plus@6.1.0-edge.3
  - @memberjunction/graphql-dataprovider@6.1.0-edge.3
  - @memberjunction/ng-dashboards@6.1.0-edge.3
  - @memberjunction/ng-core-entity-forms@6.1.0-edge.3
  - @memberjunction/ng-file-storage@6.1.0-edge.3
  - @memberjunction/ng-shared@6.1.0-edge.3
  - @memberjunction/ng-explorer-core@6.1.0-edge.3
  - @memberjunction/ng-auth-services@6.1.0-edge.3
  - @memberjunction/ng-entity-viewer@6.1.0-edge.3
  - @memberjunction/ng-conversations@6.1.0-edge.3
  - @memberjunction/ai-engine-base@6.1.0-edge.3
  - @memberjunction/tag-engine-base@6.1.0-edge.3
  - @memberjunction/ai-realtime-client@6.1.0-edge.3
  - @memberjunction/ai-vectors-memory@6.1.0-edge.3
  - @memberjunction/actions-base@6.1.0-edge.3
  - @memberjunction/ng-explorer-settings@6.1.0-edge.3
  - @memberjunction/ng-artifacts@6.1.0-edge.3
  - @memberjunction/ng-clustering@6.1.0-edge.3
  - @memberjunction/ng-dashboard-viewer@6.1.0-edge.3
  - @memberjunction/ng-entity-action-ux@6.1.0-edge.3
  - @memberjunction/communication-types@6.1.0-edge.3
  - @memberjunction/entity-communications-base@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- 9a29da4: Retire the Workflows app; make the Flow agent form first-class.

  The Workflows app owned no storage — a workflow's WHAT is a Flow agent and there is no `Workflow` table — so it was a second list of rows the AI app already listed, fronted by a canvas that duplicated the Flow agent editor and had no Save path at all. Removed, and replaced by making the agent record answer what the app was implicitly about.

  **`@memberjunction/ng-core-entity-forms`** — the AI Agents form is now tabbed: the agent type's designer (any type declaring a `UIFormSectionKey`), Details (the existing accordion set, unchanged), and Invocations. The designer pane is hidden with CSS rather than removed from the DOM, so unsaved canvas edits and canvas viewport state survive a tab switch. The default tab is the first that exists, so a Flow agent opens on its diagram.

  **`@memberjunction/ng-agents`** — new `<mj-agent-invocations>`: a read-only index of every automated pathway that invokes an agent (Scheduled Jobs, User Routines, Entity Action bindings, Record Processes, sub-agent steps and relationships, `ExposeAsAction`). Answers "what runs this when I'm not looking?", which no surface could previously answer from the agent's side.

  **`@memberjunction/ai-core-plus`** — `AgentSpec.Status` and `AgentStep.StepType` now derive from their entity fields instead of restating them. Both had drifted: `Status` declared `'Inactive'`, which `AIAgent.Status` has never accepted, so any caller setting it wrote a value the CHECK constraint rejects; `StepType` omitted `ForEach` and `While`, making loops executable but unauthorable. `AgentStep` gains `LoopBodyType` and `Configuration`, and the action mapping fields now admit the object form that callers already pass.

  **`@memberjunction/ai-agent-manager`** — `AgentSpecSync` round-trips loop fields; new pure `ValidateLoopStep` catches a loop that saves cleanly and then iterates zero times; the Architect's status validator accepts `Disabled` rather than the invalid `Inactive`, and `WorkflowAgentWriter` maps Draft/Paused workflows to `Disabled`.

  **`@memberjunction/ai-mcp-server`** — the `List_Agents` status filter no longer offers `Inactive`, which could never match a row.

  **`@memberjunction/ng-dashboards`** — the Workflows dashboard, its module, its resource component and its `ng-task-graph-editor` dependency are removed. `mj-task-graph-editor` itself is unchanged and keeps its read-only consumers.

  The `Workflow.Draft` / `Workflow.Save` / `Workflow.Validate` Remote Operations are deliberately kept — they are the agent- and MCP-facing contract and matter more now that creation is conversational.

  A migration removes the Workflows Application row from existing databases (idempotent; a no-op on a clean install). The Architect prompt template change requires `mj sync push` to take effect.

- Updated dependencies [2792d97]
- Updated dependencies [255d506]
- Updated dependencies [59def38]
- Updated dependencies [8de5f7e]
- Updated dependencies [8288711]
- Updated dependencies [48ff99f]
- Updated dependencies [9fc0e2d]
- Updated dependencies [97cbf5f]
- Updated dependencies [fccd0b2]
- Updated dependencies [9a29da4]
- Updated dependencies [0967ba7]
- Updated dependencies [de343b5]
- Updated dependencies [15319b4]
- Updated dependencies [ca4feb4]
- Updated dependencies [768980d]
- Updated dependencies [1c0d586]
  - @memberjunction/ng-conversations@6.1.0-edge.2
  - @memberjunction/core-entities@6.1.0-edge.2
  - @memberjunction/actions-base@6.1.0-edge.2
  - @memberjunction/ai-core-plus@6.1.0-edge.2
  - @memberjunction/ng-core-entity-forms@6.1.0-edge.2
  - @memberjunction/core@6.1.0-edge.2
  - @memberjunction/graphql-dataprovider@6.1.0-edge.2
  - @memberjunction/ai-engine-base@6.1.0-edge.2
  - @memberjunction/ai-realtime-client@6.1.0-edge.2
  - @memberjunction/ng-dashboards@6.1.0-edge.2
  - @memberjunction/ng-explorer-core@6.1.0-edge.2
  - @memberjunction/tag-engine-base@6.1.0-edge.2
  - @memberjunction/ng-explorer-settings@6.1.0-edge.2
  - @memberjunction/ng-shared@6.1.0-edge.2
  - @memberjunction/ng-artifacts@6.1.0-edge.2
  - @memberjunction/ng-clustering@6.1.0-edge.2
  - @memberjunction/ng-dashboard-viewer@6.1.0-edge.2
  - @memberjunction/ng-entity-action-ux@6.1.0-edge.2
  - @memberjunction/ng-entity-viewer@6.1.0-edge.2
  - @memberjunction/ng-file-storage@6.1.0-edge.2
  - @memberjunction/communication-types@6.1.0-edge.2
  - @memberjunction/entity-communications-base@6.1.0-edge.2
  - @memberjunction/ai-vectors-memory@6.1.0-edge.2
  - @memberjunction/ng-auth-services@6.1.0-edge.2

## 6.1.0-edge.1

### Minor Changes

- 394d276: Phase 0 of the unified workflow DAG engine program (plan: PR #3456) — retires three dead or superseded subsystems so the **Workflow** name is freed for the program's user-facing vocabulary, and so the task-graph engine isn't built alongside a parallel, non-functioning orchestration model.

  **Eleven tables dropped** — the Skip v1-era workflow schema (`Workflow`, `WorkflowRun`, `WorkflowEngine`), the Skip v1-era report artifact (`Report`, `ReportCategory`, `ReportSnapshot`, `ReportUserState`, `ReportVersion`), the legacy `ScheduledAction` / `ScheduledActionParam` pair, and the report-era `OutputTriggerType`. All were verified dead or superseded: nothing outside generated code read the workflow tables, the `Reports` resource type named a `DriverClass` (`ReportResource`) that exists nowhere in the repo, and the legacy scheduled-action cron due-check is mathematically always-false so authored schedules could never fire.

  **Breaking — the report execution surface is gone.** `RunReport` was already marked `@deprecated` ("Reports are no longer supported... Interactive Components and Artifacts are replacements") and read `vwReports`, which this migration drops. Removed: `IRunReportProvider`, the `RunReport` class, `RunReportParams` / `RunReportResult`, `BaseEntity.RunReportProviderToUse`, `BaseAngularComponent.RunReportToUse`, `GraphQLDataProvider.GetReportData`, the `GetReportData` GraphQL query and `CreateReportFromConversationDetailID` mutation, and the `GET /reports/:reportId` REST endpoint. Accepted deliberately in the open v6 breaking-change window. Consumers should use Interactive Components and Artifacts.

  **Scheduled Actions are superseded by Scheduled Jobs, and the UI moved with them.** Contrary to the original plan's read, the entities were live authoring surface: four Knowledge Hub / AI dashboards created and read them. Those surfaces now author a `MJ: Scheduled Jobs` row of type **Action** — the same work, executed by `ActionScheduledJobDriver`, with the action and its parameters carried in the job's `Configuration` JSON rather than in child parameter rows. `ContentSource.ScheduledActionID` becomes `ContentSource.ScheduledJobID`. A shared `action-scheduled-job` helper in `ng-dashboards` owns the mapping so it isn't triplicated across surfaces.

  **Also removed:** the `@memberjunction/scheduled-actions` and `@memberjunction/scheduled-actions-server` packages (nothing depended on either), the `MJScheduledActionEntityExtended` subclass, the "coming soon" Scheduled Actions placeholder dashboard, and the Explorer report wiring (route, `TabService.OpenReport`, `NavigationService.OpenReport`, resource-type map entry, home-pin matcher, and the dashboard add-item Reports branch).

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
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
  - @memberjunction/ng-entity-viewer@6.1.0-edge.1
  - @memberjunction/core@6.1.0-edge.1
  - @memberjunction/core-entities@6.1.0-edge.1
  - @memberjunction/ng-file-storage@6.1.0-edge.1
  - @memberjunction/ng-artifacts@6.1.0-edge.1
  - @memberjunction/ng-auth-services@6.1.0-edge.1
  - @memberjunction/ng-clustering@6.1.0-edge.1
  - @memberjunction/ng-conversations@6.1.0-edge.1
  - @memberjunction/ng-core-entity-forms@6.1.0-edge.1
  - @memberjunction/ng-dashboard-viewer@6.1.0-edge.1
  - @memberjunction/ng-dashboards@6.1.0-edge.1
  - @memberjunction/ng-entity-action-ux@6.1.0-edge.1
  - @memberjunction/ng-explorer-core@6.1.0-edge.1
  - @memberjunction/ng-explorer-settings@6.1.0-edge.1
  - @memberjunction/ng-shared@6.1.0-edge.1
  - @memberjunction/ai-core-plus@6.1.0-edge.1
  - @memberjunction/graphql-dataprovider@6.1.0-edge.1
  - @memberjunction/ai-engine-base@6.1.0-edge.1
  - @memberjunction/tag-engine-base@6.1.0-edge.1
  - @memberjunction/ai-vectors-memory@6.1.0-edge.1
  - @memberjunction/actions-base@6.1.0-edge.1
  - @memberjunction/communication-types@6.1.0-edge.1
  - @memberjunction/entity-communications-base@6.1.0-edge.1
  - @memberjunction/ai-realtime-client@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- b895f92: Angular DOM unit-testing — Phase 4 coverage push. Dev-only (test files + test-config/CI-gate scoping); no runtime change.

  Drives the Generic DOM-coverage ratchet (`scripts/dom-test-report.mjs … --max-none`) from **185 → 137** by writing DOM specs, in usage-ranked order, for every Generic Angular component appropriate for a DOM unit test. Highlights:
  - **Highest-leverage primitives** — `MjFormFieldComponent` (the field renderer behind ~4,000 usages) across its read/edit type matrix; the `ui-components` design system (`MJEmptyStateComponent`, the `mj-page-*` chrome family, `MJDropdown`/`MJCombobox`/`MJFilterPopover` via a new CDK-overlay test helper in `ng-test-utils`, the `mj-dialog` family, tabs, filter panel, left-nav).
  - **Form host stack** — `MjRecordFormContainer`, `MjFormToolbar`, `MjEntityFormHost`, `MjIsaRelatedPanel`, `FormPanelSlot`, `ExplorerEntityDataGrid`, `InteractiveForm`.
  - **Viewers, grids & dialogs** — `EntityDataGrid` + `QueryDataGrid` (AG-Grid chrome), `EntityViewer`, `ArtifactViewerPanel`, the ERD component family (`ERDComposite`/`MJEntityERD`/`ERDDiagram`), plus a broad set of panels/editors/dialogs across agents, artifacts, search, composer, list-management, scheduling, record-process-studio, user-routines, entity-action-ux, actions, and testing.
  - **`Angular/Bootstrap` onboarded** — the last untracked library tree gains a DOM test tier (`MJAuthShell`, `MJBootstrap`) and its own `--max-none=0` CI gate, so every shipped Angular library tree (Explorer, Generic, Bootstrap) is now gated.

  Reusable patterns established for the harder components: drive internal state before the first render (`setup`) rather than mutating post-render (unreliable under zoneless CD); stub the heavy core (AG-Grid, React bridge, SVG layout, plugin viewers) and spy async loaders so specs exercise the component's own chrome/wiring; add each component **and its injected services** to enumerated `tsconfig.spec.json` files (or AOT drops decorator metadata → NG0202).

  Deliberately **not** covered, and left at the 137 floor: five integration/e2e-tier orchestrators (`ConversationChatArea`, `MessageInput`, `RealtimeWhiteboardBoard`, `AITestHarness`, `RealtimeSessionOverlay`) — 1,800–4,600-line components with realtime/WebRTC/canvas cores or 14–30 dependencies, which belong in the browser regression suite rather than DOM units.

- 8d0d45a: build: declare dependencies that npm's hoisting was silently supplying, as part of the monorepo's cutover to pnpm.

  Under npm, a package could import a module it never declared and still resolve it, because npm flattens everything into the workspace-root `node_modules`. pnpm's strict, isolated linking gives a package only what it declares — so each of these was a latent bug that happened to work. They are fixed here independently of the package manager; nothing about the published API changes.

  Added declarations: `@types/mssql` (codegen-lib, sqlserver-dataprovider, testing-cli, testing-integration, react-test-harness), `@types/pg` (codegen-lib), `@types/express` (messaging-adapters, server-extensions-core), `@types/fs-extra` (codegen-lib), `@types/babel__traverse` (react-linter), `ora` (ai-cli), `glob` (react-test-harness), `tslib` (ng-bootstrap, which compiles with `importHelpers`), `@auth0/auth0-spa-js` (ng-auth-services), `@memberjunction/core-entities` + `@memberjunction/global` + `@memberjunction/aiengine` (cli), and `@memberjunction/ng-react` (ng-explorer-core, reached from a generated file).

  Two changes are more than a declaration:
  - **`@memberjunction/server`**: `@types/express` moves `^4.17.25` → `^5.0.6`. The package declares `express@^5.2.1` at runtime, so it was only compiling because hoisting supplied the v5 types that six sibling packages declare. The types now match the express it actually runs.
  - **`@memberjunction/ng-auth-services`**: `angularProviderFactory` gains an explicit `Provider[]` return type. Declaring `@auth0/auth0-spa-js` alone does not resolve TS2742 — the emitted declaration file still needed a nameable type rather than one inferred through a transitive package path.
  - **`@memberjunction/scheduled-actions-server`**: drops `@types/axios`, a deprecated stub package that carries no type definitions; its presence made TypeScript auto-include it and then fail to find any types. axios ships its own.

- Updated dependencies [b895f92]
- Updated dependencies [b895f92]
- Updated dependencies [2412415]
- Updated dependencies [9699d0e]
- Updated dependencies [ea003fc]
- Updated dependencies [052b4c7]
- Updated dependencies [9a905e8]
- Updated dependencies [841e6ea]
- Updated dependencies [1d88e00]
- Updated dependencies [d26e202]
- Updated dependencies [85a8f15]
- Updated dependencies [27e4d09]
- Updated dependencies [8d0d45a]
  - @memberjunction/ng-conversations@6.1.0-edge.0
  - @memberjunction/ng-entity-viewer@6.1.0-edge.0
  - @memberjunction/ng-artifacts@6.1.0-edge.0
  - @memberjunction/ng-entity-action-ux@6.1.0-edge.0
  - @memberjunction/ng-core-entity-forms@6.1.0-edge.0
  - @memberjunction/ng-dashboards@6.1.0-edge.0
  - @memberjunction/ng-explorer-core@6.1.0-edge.0
  - @memberjunction/ng-explorer-settings@6.1.0-edge.0
  - @memberjunction/core-entities@6.1.0-edge.0
  - @memberjunction/actions-base@6.1.0-edge.0
  - @memberjunction/core@6.1.0-edge.0
  - @memberjunction/ng-shared@6.1.0-edge.0
  - @memberjunction/ng-file-storage@6.1.0-edge.0
  - @memberjunction/ng-auth-services@6.1.0-edge.0
  - @memberjunction/ng-clustering@6.1.0-edge.0
  - @memberjunction/ng-dashboard-viewer@6.1.0-edge.0
  - @memberjunction/ai-engine-base@6.1.0-edge.0
  - @memberjunction/ai-core-plus@6.1.0-edge.0
  - @memberjunction/tag-engine-base@6.1.0-edge.0
  - @memberjunction/communication-types@6.1.0-edge.0
  - @memberjunction/entity-communications-base@6.1.0-edge.0
  - @memberjunction/graphql-dataprovider@6.1.0-edge.0
  - @memberjunction/ai-vectors-memory@6.1.0-edge.0
  - @memberjunction/ai-realtime-client@6.1.0-edge.0

## 6.0.0

### Patch Changes

- Updated dependencies [a2670a9]
  - @memberjunction/core@6.0.0
  - @memberjunction/ai-engine-base@6.0.0
  - @memberjunction/ai-core-plus@6.0.0
  - @memberjunction/tag-engine-base@6.0.0
  - @memberjunction/ai-vectors-memory@6.0.0
  - @memberjunction/actions-base@6.0.0
  - @memberjunction/ng-auth-services@6.0.0
  - @memberjunction/ng-core-entity-forms@6.0.0
  - @memberjunction/ng-dashboards@6.0.0
  - @memberjunction/ng-explorer-core@6.0.0
  - @memberjunction/ng-explorer-settings@6.0.0
  - @memberjunction/ng-shared@6.0.0
  - @memberjunction/ng-artifacts@6.0.0
  - @memberjunction/ng-clustering@6.0.0
  - @memberjunction/ng-conversations@6.0.0
  - @memberjunction/ng-dashboard-viewer@6.0.0
  - @memberjunction/ng-entity-action-ux@6.0.0
  - @memberjunction/ng-entity-viewer@6.0.0
  - @memberjunction/ng-file-storage@6.0.0
  - @memberjunction/communication-types@6.0.0
  - @memberjunction/entity-communications-base@6.0.0
  - @memberjunction/graphql-dataprovider@6.0.0
  - @memberjunction/core-entities@6.0.0
  - @memberjunction/ai-realtime-client@6.0.0

## 5.51.0

### Patch Changes

- 1e048ef: Fix MJ Explorer lazy module loading: chunks are now deduped by an explicit `chunkId` instead of loader source text (which collapsed all 18 chunks into one and stopped lazy-only registrations like `FeaturePipelinesResource` from ever loading), and lookups fall back to the subclass key alone so resolution survives build-mode renames of the base class (`_BaseResourceComponent`, `BaseResourceComponent2`). Failed chunk imports now retry on the next navigation instead of caching the rejection for the rest of the session. Downstream apps must regenerate their lazy config (`mj codegen manifest --lazy-config …`) after upgrading — generated entries changed shape from a loader function to `{ chunkId, load }`, and `GetSnapshot().chunkCount` was renamed `loadedChunkCount`.
- Updated dependencies [1e048ef]
- Updated dependencies [a8fc549]
  - @memberjunction/ng-dashboards@5.51.0
  - @memberjunction/ng-explorer-core@5.51.0
  - @memberjunction/core@5.51.0
  - @memberjunction/ng-shared@5.51.0
  - @memberjunction/ai-engine-base@5.51.0
  - @memberjunction/ai-core-plus@5.51.0
  - @memberjunction/tag-engine-base@5.51.0
  - @memberjunction/ai-vectors-memory@5.51.0
  - @memberjunction/actions-base@5.51.0
  - @memberjunction/ng-auth-services@5.51.0
  - @memberjunction/ng-core-entity-forms@5.51.0
  - @memberjunction/ng-explorer-settings@5.51.0
  - @memberjunction/ng-artifacts@5.51.0
  - @memberjunction/ng-clustering@5.51.0
  - @memberjunction/ng-conversations@5.51.0
  - @memberjunction/ng-dashboard-viewer@5.51.0
  - @memberjunction/ng-entity-action-ux@5.51.0
  - @memberjunction/ng-entity-viewer@5.51.0
  - @memberjunction/ng-file-storage@5.51.0
  - @memberjunction/communication-types@5.51.0
  - @memberjunction/entity-communications-base@5.51.0
  - @memberjunction/graphql-dataprovider@5.51.0
  - @memberjunction/core-entities@5.51.0
  - @memberjunction/ai-realtime-client@5.51.0

## 5.50.0

### Patch Changes

- 623dfc5: Break CodeGen FK cycle between AIAgentRun, AIPromptRun, and ConversationDetail. Move SummaryPromptRunID from ConversationDetail to a new ConversationCompactionRun audit table. Remove AgentRunID from AIPromptRun (derivable via AIAgentRunStep.TargetLogID). Remove agentRunId from AIPromptParams and all write sites across the prompt/agent stack.
- Updated dependencies [1c991f7]
- Updated dependencies [938ae80]
- Updated dependencies [623dfc5]
- Updated dependencies [8ce3356]
- Updated dependencies [12691e3]
- Updated dependencies [1afdc40]
- Updated dependencies [28c1dcd]
- Updated dependencies [d36131a]
- Updated dependencies [8580aef]
- Updated dependencies [35fb5e3]
- Updated dependencies [abab5dc]
- Updated dependencies [ce6374c]
- Updated dependencies [86832fa]
- Updated dependencies [deb02b4]
- Updated dependencies [764d6f6]
- Updated dependencies [0ba33b3]
- Updated dependencies [03fc891]
- Updated dependencies [fe1b8e7]
- Updated dependencies [dd04a24]
  - @memberjunction/ng-explorer-core@5.50.0
  - @memberjunction/ng-explorer-settings@5.50.0
  - @memberjunction/core-entities@5.50.0
  - @memberjunction/ng-conversations@5.50.0
  - @memberjunction/core@5.50.0
  - @memberjunction/ai-core-plus@5.50.0
  - @memberjunction/ng-core-entity-forms@5.50.0
  - @memberjunction/ng-artifacts@5.50.0
  - @memberjunction/communication-types@5.50.0
  - @memberjunction/ng-dashboards@5.50.0
  - @memberjunction/ng-entity-viewer@5.50.0
  - @memberjunction/actions-base@5.50.0
  - @memberjunction/ng-file-storage@5.50.0
  - @memberjunction/ai-engine-base@5.50.0
  - @memberjunction/tag-engine-base@5.50.0
  - @memberjunction/ng-shared@5.50.0
  - @memberjunction/ng-clustering@5.50.0
  - @memberjunction/ng-dashboard-viewer@5.50.0
  - @memberjunction/ng-entity-action-ux@5.50.0
  - @memberjunction/entity-communications-base@5.50.0
  - @memberjunction/graphql-dataprovider@5.50.0
  - @memberjunction/ai-vectors-memory@5.50.0
  - @memberjunction/ng-auth-services@5.50.0
  - @memberjunction/ai-realtime-client@5.50.0

## 5.49.0

### Patch Changes

- Updated dependencies [d3f9d77]
- Updated dependencies [463aa51]
- Updated dependencies [c5e4b9e]
- Updated dependencies [4c441dd]
- Updated dependencies [1e5b9b2]
- Updated dependencies [a8cb2b6]
- Updated dependencies [88d707b]
- Updated dependencies [02c8a15]
- Updated dependencies [505c8b5]
- Updated dependencies [88d707b]
- Updated dependencies [1a15bd2]
- Updated dependencies [b52ffa8]
- Updated dependencies [85575cf]
- Updated dependencies [14e2117]
- Updated dependencies [3993034]
- Updated dependencies [9e2278c]
- Updated dependencies [bc388e3]
- Updated dependencies [42fc86b]
- Updated dependencies [9c07270]
- Updated dependencies [e945700]
- Updated dependencies [1475e6c]
- Updated dependencies [6d0ec83]
- Updated dependencies [c220620]
- Updated dependencies [70c658c]
- Updated dependencies [b5a8e3f]
  - @memberjunction/ng-core-entity-forms@5.49.0
  - @memberjunction/ng-dashboards@5.49.0
  - @memberjunction/ng-explorer-core@5.49.0
  - @memberjunction/ng-explorer-settings@5.49.0
  - @memberjunction/core@5.49.0
  - @memberjunction/ai-core-plus@5.49.0
  - @memberjunction/core-entities@5.49.0
  - @memberjunction/ng-conversations@5.49.0
  - @memberjunction/graphql-dataprovider@5.49.0
  - @memberjunction/communication-types@5.49.0
  - @memberjunction/ai-realtime-client@5.49.0
  - @memberjunction/ng-artifacts@5.49.0
  - @memberjunction/ng-clustering@5.49.0
  - @memberjunction/ng-dashboard-viewer@5.49.0
  - @memberjunction/ng-entity-viewer@5.49.0
  - @memberjunction/ng-file-storage@5.49.0
  - @memberjunction/ai-engine-base@5.49.0
  - @memberjunction/tag-engine-base@5.49.0
  - @memberjunction/ai-vectors-memory@5.49.0
  - @memberjunction/actions-base@5.49.0
  - @memberjunction/ng-auth-services@5.49.0
  - @memberjunction/ng-shared@5.49.0
  - @memberjunction/ng-entity-action-ux@5.49.0
  - @memberjunction/entity-communications-base@5.49.0

## 5.48.0

### Patch Changes

- Updated dependencies [09e1b4b]
- Updated dependencies [fbaf5fd]
- Updated dependencies [c20723a]
- Updated dependencies [bda123a]
- Updated dependencies [f613d0d]
- Updated dependencies [d1e1a15]
  - @memberjunction/ng-artifacts@5.48.0
  - @memberjunction/ng-conversations@5.48.0
  - @memberjunction/ng-explorer-core@5.48.0
  - @memberjunction/core@5.48.0
  - @memberjunction/ng-dashboards@5.48.0
  - @memberjunction/ai-realtime-client@5.48.0
  - @memberjunction/ng-core-entity-forms@5.48.0
  - @memberjunction/ng-shared@5.48.0
  - @memberjunction/core-entities@5.48.0
  - @memberjunction/ng-dashboard-viewer@5.48.0
  - @memberjunction/ai-engine-base@5.48.0
  - @memberjunction/ai-core-plus@5.48.0
  - @memberjunction/tag-engine-base@5.48.0
  - @memberjunction/ai-vectors-memory@5.48.0
  - @memberjunction/actions-base@5.48.0
  - @memberjunction/ng-auth-services@5.48.0
  - @memberjunction/ng-explorer-settings@5.48.0
  - @memberjunction/ng-clustering@5.48.0
  - @memberjunction/ng-entity-action-ux@5.48.0
  - @memberjunction/ng-entity-viewer@5.48.0
  - @memberjunction/ng-file-storage@5.48.0
  - @memberjunction/communication-types@5.48.0
  - @memberjunction/entity-communications-base@5.48.0
  - @memberjunction/graphql-dataprovider@5.48.0

## 5.47.0

### Patch Changes

- Updated dependencies [b216f2b]
- Updated dependencies [46a06ac]
  - @memberjunction/core@5.47.0
  - @memberjunction/ng-dashboards@5.47.0
  - @memberjunction/ai-engine-base@5.47.0
  - @memberjunction/ai-core-plus@5.47.0
  - @memberjunction/tag-engine-base@5.47.0
  - @memberjunction/ai-vectors-memory@5.47.0
  - @memberjunction/actions-base@5.47.0
  - @memberjunction/ng-auth-services@5.47.0
  - @memberjunction/ng-core-entity-forms@5.47.0
  - @memberjunction/ng-explorer-core@5.47.0
  - @memberjunction/ng-explorer-settings@5.47.0
  - @memberjunction/ng-shared@5.47.0
  - @memberjunction/ng-artifacts@5.47.0
  - @memberjunction/ng-clustering@5.47.0
  - @memberjunction/ng-conversations@5.47.0
  - @memberjunction/ng-dashboard-viewer@5.47.0
  - @memberjunction/ng-entity-action-ux@5.47.0
  - @memberjunction/ng-entity-viewer@5.47.0
  - @memberjunction/ng-file-storage@5.47.0
  - @memberjunction/communication-types@5.47.0
  - @memberjunction/entity-communications-base@5.47.0
  - @memberjunction/graphql-dataprovider@5.47.0
  - @memberjunction/core-entities@5.47.0
  - @memberjunction/ai-realtime-client@5.47.0

## 5.46.0

### Patch Changes

- Updated dependencies [d526470]
- Updated dependencies [84fa44c]
- Updated dependencies [33741fc]
- Updated dependencies [ef3e802]
  - @memberjunction/core@5.46.0
  - @memberjunction/core-entities@5.46.0
  - @memberjunction/ng-core-entity-forms@5.46.0
  - @memberjunction/ai-engine-base@5.46.0
  - @memberjunction/ai-core-plus@5.46.0
  - @memberjunction/tag-engine-base@5.46.0
  - @memberjunction/ai-vectors-memory@5.46.0
  - @memberjunction/actions-base@5.46.0
  - @memberjunction/ng-auth-services@5.46.0
  - @memberjunction/ng-dashboards@5.46.0
  - @memberjunction/ng-explorer-core@5.46.0
  - @memberjunction/ng-explorer-settings@5.46.0
  - @memberjunction/ng-shared@5.46.0
  - @memberjunction/ng-artifacts@5.46.0
  - @memberjunction/ng-clustering@5.46.0
  - @memberjunction/ng-conversations@5.46.0
  - @memberjunction/ng-dashboard-viewer@5.46.0
  - @memberjunction/ng-entity-action-ux@5.46.0
  - @memberjunction/ng-entity-viewer@5.46.0
  - @memberjunction/ng-file-storage@5.46.0
  - @memberjunction/communication-types@5.46.0
  - @memberjunction/entity-communications-base@5.46.0
  - @memberjunction/graphql-dataprovider@5.46.0
  - @memberjunction/ai-realtime-client@5.46.0

## 5.45.1

### Patch Changes

- Updated dependencies [572d219]
  - @memberjunction/ai-core-plus@5.45.1
  - @memberjunction/ng-conversations@5.45.1
  - @memberjunction/ai-engine-base@5.45.1
  - @memberjunction/ng-core-entity-forms@5.45.1
  - @memberjunction/ng-dashboards@5.45.1
  - @memberjunction/ng-explorer-core@5.45.1
  - @memberjunction/ng-shared@5.45.1
  - @memberjunction/graphql-dataprovider@5.45.1
  - @memberjunction/ng-clustering@5.45.1
  - @memberjunction/ng-explorer-settings@5.45.1
  - @memberjunction/ng-file-storage@5.45.1
  - @memberjunction/ng-artifacts@5.45.1
  - @memberjunction/ng-entity-action-ux@5.45.1
  - @memberjunction/ng-entity-viewer@5.45.1
  - @memberjunction/ng-dashboard-viewer@5.45.1
  - @memberjunction/tag-engine-base@5.45.1
  - @memberjunction/ai-realtime-client@5.45.1
  - @memberjunction/ai-vectors-memory@5.45.1
  - @memberjunction/actions-base@5.45.1
  - @memberjunction/ng-auth-services@5.45.1
  - @memberjunction/communication-types@5.45.1
  - @memberjunction/entity-communications-base@5.45.1
  - @memberjunction/core@5.45.1
  - @memberjunction/core-entities@5.45.1

## 5.45.0

### Patch Changes

- 21e33fe: Move Skip to a client-side Open App and remove server-embedded agent; scope-gate query/view/search resolvers with API-key scope authorization; add credential-store fallback for component registry keys; support Open App in-process lifecycle hooks with interactive prompts.
- Updated dependencies [45d121b]
- Updated dependencies [21e33fe]
- Updated dependencies [b7cf50f]
- Updated dependencies [13716e4]
- Updated dependencies [f4f11fa]
- Updated dependencies [e370816]
- Updated dependencies [fbee64c]
- Updated dependencies [6e10f66]
- Updated dependencies [b2927f1]
- Updated dependencies [6125dcd]
- Updated dependencies [ad9f4a3]
- Updated dependencies [c1f2d3d]
- Updated dependencies [0b1e009]
  - @memberjunction/core@5.45.0
  - @memberjunction/ng-dashboards@5.45.0
  - @memberjunction/graphql-dataprovider@5.45.0
  - @memberjunction/ng-core-entity-forms@5.45.0
  - @memberjunction/ng-artifacts@5.45.0
  - @memberjunction/ng-conversations@5.45.0
  - @memberjunction/core-entities@5.45.0
  - @memberjunction/ng-explorer-core@5.45.0
  - @memberjunction/ai-engine-base@5.45.0
  - @memberjunction/ai-core-plus@5.45.0
  - @memberjunction/tag-engine-base@5.45.0
  - @memberjunction/ai-vectors-memory@5.45.0
  - @memberjunction/actions-base@5.45.0
  - @memberjunction/ng-auth-services@5.45.0
  - @memberjunction/ng-explorer-settings@5.45.0
  - @memberjunction/ng-shared@5.45.0
  - @memberjunction/ng-clustering@5.45.0
  - @memberjunction/ng-dashboard-viewer@5.45.0
  - @memberjunction/ng-entity-action-ux@5.45.0
  - @memberjunction/ng-entity-viewer@5.45.0
  - @memberjunction/ng-file-storage@5.45.0
  - @memberjunction/communication-types@5.45.0
  - @memberjunction/entity-communications-base@5.45.0
  - @memberjunction/ai-realtime-client@5.45.0

## 5.44.0

### Minor Changes

- 2f9b863: Add WorkOS (AuthKit) as a first-class authentication provider — end to end, server-side JWT validation and browser-side login. A deployment can now set `type: 'workos'` (server) / `AUTH_TYPE: 'workos'` (browser) and authenticate users through WorkOS just like Auth0, Okta, MSAL, Cognito, or Google.
  - **Server** (`@memberjunction/auth-providers`): `WorkOSProvider` extends `BaseAuthProvider`, registered via `@RegisterClass(BaseAuthProvider, 'workos')`. Maps AuthKit JWT claims to `AuthUserInfo` (with graceful fallbacks) and validates `clientId`; issuer matching, JWKS caching, and retry/backoff are inherited. Wired into `AuthProviderFactory`.
  - **Client** (`@memberjunction/ng-auth-services`): `MJWorkOSProvider` extends `MJAuthBase`, registered via `@RegisterClass(MJAuthBase, 'workos')`. Wraps the `@workos-inc/authkit-js` SDK (`createClient`/`signIn`/`signOut`/`getUser`/`getAccessToken`) behind the standardized provider contract with semantic error classification.
  - **Core** (`@memberjunction/core`): `AUTH_PROVIDER_TYPES` gains `WORKOS: 'workos'`.
  - **Env typing** (`@memberjunction/ng-bootstrap`): the `AUTH_TYPE` union gains `'workos'`, plus `WORKOS_CLIENTID` / `WORKOS_REDIRECT_URI` / `WORKOS_API_HOSTNAME` / `WORKOS_DEV_MODE` keys.

  Includes a full end-to-end integration guide (`packages/AuthProviders/WORKOS.md`) covering the two WorkOS-specific gotchas: the required `email` JWT Template (AuthKit access tokens omit email, which MJ keys users on) and matching the enforced `aud` claim. Additive only.

### Patch Changes

- Updated dependencies [3633fbb]
- Updated dependencies [1367fbb]
- Updated dependencies [5396d90]
- Updated dependencies [e84c85b]
- Updated dependencies [f8be8a0]
- Updated dependencies [7279819]
- Updated dependencies [d44e430]
- Updated dependencies [6f74b17]
- Updated dependencies [914acd4]
- Updated dependencies [18b5bf0]
- Updated dependencies [04f7863]
- Updated dependencies [be5ab50]
- Updated dependencies [45df197]
- Updated dependencies [aa9102d]
- Updated dependencies [2f926df]
- Updated dependencies [0476455]
- Updated dependencies [9f96357]
- Updated dependencies [863a10d]
- Updated dependencies [2f9b863]
  - @memberjunction/ai-engine-base@5.44.0
  - @memberjunction/ai-core-plus@5.44.0
  - @memberjunction/ng-core-entity-forms@5.44.0
  - @memberjunction/ng-conversations@5.44.0
  - @memberjunction/graphql-dataprovider@5.44.0
  - @memberjunction/core-entities@5.44.0
  - @memberjunction/core@5.44.0
  - @memberjunction/ng-entity-viewer@5.44.0
  - @memberjunction/ng-clustering@5.44.0
  - @memberjunction/ng-dashboard-viewer@5.44.0
  - @memberjunction/ng-dashboards@5.44.0
  - @memberjunction/ng-explorer-core@5.44.0
  - @memberjunction/ng-explorer-settings@5.44.0
  - @memberjunction/ai-vectors-memory@5.44.0
  - @memberjunction/ng-shared@5.44.0
  - @memberjunction/ng-artifacts@5.44.0
  - @memberjunction/ai-realtime-client@5.44.0
  - @memberjunction/ng-entity-action-ux@5.44.0
  - @memberjunction/ng-file-storage@5.44.0
  - @memberjunction/ng-auth-services@5.44.0
  - @memberjunction/tag-engine-base@5.44.0
  - @memberjunction/actions-base@5.44.0
  - @memberjunction/communication-types@5.44.0
  - @memberjunction/entity-communications-base@5.44.0

## 5.43.0

### Patch Changes

- Updated dependencies [40eb4e0]
- Updated dependencies [9f6aa87]
- Updated dependencies [9200b13]
- Updated dependencies [ad8d8f1]
- Updated dependencies [a4cdfb0]
- Updated dependencies [3eaa05a]
  - @memberjunction/core@5.43.0
  - @memberjunction/ai-core-plus@5.43.0
  - @memberjunction/core-entities@5.43.0
  - @memberjunction/ng-conversations@5.43.0
  - @memberjunction/ai-engine-base@5.43.0
  - @memberjunction/tag-engine-base@5.43.0
  - @memberjunction/ai-vectors-memory@5.43.0
  - @memberjunction/actions-base@5.43.0
  - @memberjunction/ng-auth-services@5.43.0
  - @memberjunction/ng-core-entity-forms@5.43.0
  - @memberjunction/ng-dashboards@5.43.0
  - @memberjunction/ng-explorer-core@5.43.0
  - @memberjunction/ng-explorer-settings@5.43.0
  - @memberjunction/ng-shared@5.43.0
  - @memberjunction/ng-artifacts@5.43.0
  - @memberjunction/ng-clustering@5.43.0
  - @memberjunction/ng-dashboard-viewer@5.43.0
  - @memberjunction/ng-entity-action-ux@5.43.0
  - @memberjunction/ng-entity-viewer@5.43.0
  - @memberjunction/ng-file-storage@5.43.0
  - @memberjunction/communication-types@5.43.0
  - @memberjunction/entity-communications-base@5.43.0
  - @memberjunction/graphql-dataprovider@5.43.0
  - @memberjunction/ai-realtime-client@5.43.0

## 5.42.0

### Patch Changes

- 08c016c: Add `@memberjunction/ai-bridge-livekit-native` — the real native LiveKit room client that wraps `@livekit/rtc-node` behind the `NativeRoomModule` contract `LiveKitNativeMeetingSdk` expects, giving the agent two-way audio (publish the agent's voice + subscribe to per-participant audio for diarized hearing) in a live LiveKit room. `@livekit/rtc-node` is an optionalDependency loaded lazily, so the package builds/tests with no addon (fake-module tests). Also regenerates the pre-built class-registration manifests to include `LoopbackBridge` from `@memberjunction/ai-bridge-server`.
- Updated dependencies [313c1c5]
- Updated dependencies [256ab06]
- Updated dependencies [9b9b484]
- Updated dependencies [e7c2437]
- Updated dependencies [37c73f6]
- Updated dependencies [0c6bf61]
- Updated dependencies [5fde509]
- Updated dependencies [4ec1732]
- Updated dependencies [2f225e4]
- Updated dependencies [6d970cd]
- Updated dependencies [ccaf49b]
- Updated dependencies [0fa3cbc]
- Updated dependencies [e4235fd]
- Updated dependencies [3ee0f22]
- Updated dependencies [a5d4a15]
- Updated dependencies [da5a3dd]
  - @memberjunction/ng-explorer-core@5.42.0
  - @memberjunction/ng-dashboards@5.42.0
  - @memberjunction/ai-core-plus@5.42.0
  - @memberjunction/core@5.42.0
  - @memberjunction/ng-conversations@5.42.0
  - @memberjunction/communication-types@5.42.0
  - @memberjunction/ai-vectors-memory@5.42.0
  - @memberjunction/graphql-dataprovider@5.42.0
  - @memberjunction/actions-base@5.42.0
  - @memberjunction/core-entities@5.42.0
  - @memberjunction/ng-entity-viewer@5.42.0
  - @memberjunction/ng-core-entity-forms@5.42.0
  - @memberjunction/ng-explorer-settings@5.42.0
  - @memberjunction/ng-artifacts@5.42.0
  - @memberjunction/ng-file-storage@5.42.0
  - @memberjunction/ai-engine-base@5.42.0
  - @memberjunction/ng-shared@5.42.0
  - @memberjunction/tag-engine-base@5.42.0
  - @memberjunction/ng-auth-services@5.42.0
  - @memberjunction/ng-clustering@5.42.0
  - @memberjunction/ng-dashboard-viewer@5.42.0
  - @memberjunction/entity-communications-base@5.42.0
  - @memberjunction/ai-realtime-client@5.42.0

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
- Updated dependencies [6f227ab]
- Updated dependencies [2e48d1a]
- Updated dependencies [34d17e2]
- Updated dependencies [cd6c5f0]
- Updated dependencies [8c8b658]
- Updated dependencies [659ee5b]
- Updated dependencies [cc604aa]
- Updated dependencies [4b30726]
- Updated dependencies [ef5a5d7]
- Updated dependencies [15b743b]
- Updated dependencies [a5f5472]
- Updated dependencies [ddaa30e]
- Updated dependencies [1568bae]
- Updated dependencies [4b3fb9d]
- Updated dependencies [fb2a22f]
- Updated dependencies [c5d93a0]
  - @memberjunction/core@5.41.0
  - @memberjunction/core-entities@5.41.0
  - @memberjunction/ng-core-entity-forms@5.41.0
  - @memberjunction/ai-realtime-client@5.41.0
  - @memberjunction/ng-conversations@5.41.0
  - @memberjunction/graphql-dataprovider@5.41.0
  - @memberjunction/ai-engine-base@5.41.0
  - @memberjunction/ai-core-plus@5.41.0
  - @memberjunction/ng-dashboards@5.41.0
  - @memberjunction/ng-artifacts@5.41.0
  - @memberjunction/tag-engine-base@5.41.0
  - @memberjunction/ai-vectors-memory@5.41.0
  - @memberjunction/actions-base@5.41.0
  - @memberjunction/ng-auth-services@5.41.0
  - @memberjunction/ng-explorer-core@5.41.0
  - @memberjunction/ng-explorer-settings@5.41.0
  - @memberjunction/ng-shared@5.41.0
  - @memberjunction/ng-clustering@5.41.0
  - @memberjunction/ng-dashboard-viewer@5.41.0
  - @memberjunction/ng-entity-viewer@5.41.0
  - @memberjunction/ng-file-storage@5.41.0
  - @memberjunction/communication-types@5.41.0
  - @memberjunction/entity-communications-base@5.41.0

## 5.40.2

### Patch Changes

- Updated dependencies [3da89ef]
- Updated dependencies [da2ee38]
  - @memberjunction/ng-artifacts@5.40.2
  - @memberjunction/ng-dashboards@5.40.2
  - @memberjunction/ng-explorer-core@5.40.2
  - @memberjunction/ng-dashboard-viewer@5.40.2
  - @memberjunction/ai-engine-base@5.40.2
  - @memberjunction/ai-core-plus@5.40.2
  - @memberjunction/tag-engine-base@5.40.2
  - @memberjunction/ai-vectors-memory@5.40.2
  - @memberjunction/actions-base@5.40.2
  - @memberjunction/ng-auth-services@5.40.2
  - @memberjunction/ng-core-entity-forms@5.40.2
  - @memberjunction/ng-explorer-settings@5.40.2
  - @memberjunction/ng-shared@5.40.2
  - @memberjunction/ng-clustering@5.40.2
  - @memberjunction/ng-entity-viewer@5.40.2
  - @memberjunction/ng-file-storage@5.40.2
  - @memberjunction/communication-types@5.40.2
  - @memberjunction/entity-communications-base@5.40.2
  - @memberjunction/graphql-dataprovider@5.40.2
  - @memberjunction/core@5.40.2
  - @memberjunction/core-entities@5.40.2

## 5.40.1

### Patch Changes

- Updated dependencies [e50381b]
  - @memberjunction/core@5.40.1
  - @memberjunction/ai-engine-base@5.40.1
  - @memberjunction/ai-core-plus@5.40.1
  - @memberjunction/tag-engine-base@5.40.1
  - @memberjunction/ai-vectors-memory@5.40.1
  - @memberjunction/actions-base@5.40.1
  - @memberjunction/ng-auth-services@5.40.1
  - @memberjunction/ng-core-entity-forms@5.40.1
  - @memberjunction/ng-dashboards@5.40.1
  - @memberjunction/ng-explorer-core@5.40.1
  - @memberjunction/ng-explorer-settings@5.40.1
  - @memberjunction/ng-shared@5.40.1
  - @memberjunction/ng-artifacts@5.40.1
  - @memberjunction/ng-clustering@5.40.1
  - @memberjunction/ng-dashboard-viewer@5.40.1
  - @memberjunction/ng-entity-viewer@5.40.1
  - @memberjunction/ng-file-storage@5.40.1
  - @memberjunction/communication-types@5.40.1
  - @memberjunction/entity-communications-base@5.40.1
  - @memberjunction/graphql-dataprovider@5.40.1
  - @memberjunction/core-entities@5.40.1

## 5.40.0

### Minor Changes

- 43e6c0f: MJ-issued magic-link sessions for external, app-scoped users: passwordless, single-use (or multi-use) invite links that sign external users into MJExplorer confined to one application and a per-link role. MJ issues and validates its own RS256 session tokens (published via JWKS, accepted by the standard auth-provider path), so there's no external IdP dependency or per-user IdP cost. Invite scope (app, role, expiry, max uses) is configured per link, with support for per-invite app/role, resource-scoped RLS sharing, and anonymous sessions — a shared Anonymous principal whose scope rides per-session JWT claims rather than DB roles, so concurrent anonymous visitors can't accrete privileges.

  Also includes two framework changes made along the way:
  - **RunView server-cache RLS fix:** the cache fingerprint now incorporates the per-user Row-Level-Security where-clause, so an RLS-scoped read can no longer be served an unscoped cached result. No-op for users without an RLS filter (byte-identical fingerprint), so normal caching is untouched.
  - **BaseEngine degrades gracefully under restricted roles:** a config load that fails because the current user lacks Read permission is now treated as a permanent condition — the property loads empty and the engine is marked loaded — instead of looping on "not marking as loaded", which previously hung the MJExplorer shell for least-privilege users (e.g. magic-link guests). Only genuinely transient failures (network, server restart) keep retrying.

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

- 7bbfd62: Add PreShellGuard for request-scoped TenantContext and auth fixes in MJServer CurrentUserContextResolver
- Updated dependencies [804f9f6]
- Updated dependencies [73bb233]
- Updated dependencies [7bbfd62]
- Updated dependencies [f2cca15]
- Updated dependencies [43e6c0f]
- Updated dependencies [253a188]
- Updated dependencies [40e90fa]
- Updated dependencies [6957711]
  - @memberjunction/core@5.40.0
  - @memberjunction/core-entities@5.40.0
  - @memberjunction/ng-dashboards@5.40.0
  - @memberjunction/ng-clustering@5.40.0
  - @memberjunction/ng-entity-viewer@5.40.0
  - @memberjunction/ng-core-entity-forms@5.40.0
  - @memberjunction/graphql-dataprovider@5.40.0
  - @memberjunction/ng-artifacts@5.40.0
  - @memberjunction/ng-auth-services@5.40.0
  - @memberjunction/ng-explorer-core@5.40.0
  - @memberjunction/ng-shared@5.40.0
  - @memberjunction/tag-engine-base@5.40.0
  - @memberjunction/ai-engine-base@5.40.0
  - @memberjunction/ai-core-plus@5.40.0
  - @memberjunction/ai-vectors-memory@5.40.0
  - @memberjunction/actions-base@5.40.0
  - @memberjunction/ng-explorer-settings@5.40.0
  - @memberjunction/ng-dashboard-viewer@5.40.0
  - @memberjunction/ng-file-storage@5.40.0
  - @memberjunction/communication-types@5.40.0
  - @memberjunction/entity-communications-base@5.40.0

## 5.39.0

### Minor Changes

- 0f9acba: feat(knowledge-hub): Classify sub-app decomposition + new classification features

  Decompose the Classify (content autotagging) dashboard from a single ~5,150-line component into a thin host shell plus 6 self-contained tab sub-page components and 4 dialog components, with a shared pure helper layer. Cacheable metadata reuses the existing `KnowledgeHubMetadataEngine` / `TagEngineBase` / `AIEngineBase`; high-volume rows stay on `RunView`.

  Surfaces backend capabilities that previously had no UI:
  - **Suggestions Inbox** — human-in-the-loop review queue over `MJ: Tag Suggestions` (approve / merge / reject).
  - **Tag Health** — real merge-candidate / low-usage / wide-node signals, replacing the prior heuristic.
  - **Governance / Synonyms / Scope** editors on the Taxonomy tag panel (typed `MJTag` flags, synonym approval workflow, tag scope).
  - **Config parity** — full `IContentSourceConfiguration` (taxonomy mode, thresholds, tag root, budgets, toggles, effective-values) inline in the source form, which is now sectioned and a resizable, width-remembering slide-in.
  - **Dry-run preview** — in-memory disposition preview of a source's tags under its current mode + thresholds (no LLM call, nothing persisted).

  Adds `TagSynonym.Status` (`Active`/`Pending`/`Rejected`, default `Active`) for the synonym approval workflow — additive and backward-compatible — with the regenerated entity, server, and form code. `ng-bootstrap`'s class manifest + allow-list pick up `TagEngineBase`.

### Patch Changes

- Updated dependencies [361eb4c]
- Updated dependencies [f4bf584]
- Updated dependencies [f60e340]
- Updated dependencies [bd95e83]
- Updated dependencies [1b69c68]
- Updated dependencies [3c53858]
- Updated dependencies [3b29882]
- Updated dependencies [d1cc0ad]
- Updated dependencies [db4addf]
- Updated dependencies [0f9acba]
- Updated dependencies [ae74fd5]
- Updated dependencies [1b0f355]
- Updated dependencies [9bc2916]
- Updated dependencies [34fe6d1]
- Updated dependencies [a101a34]
  - @memberjunction/core@5.39.0
  - @memberjunction/graphql-dataprovider@5.39.0
  - @memberjunction/ng-dashboards@5.39.0
  - @memberjunction/ng-explorer-core@5.39.0
  - @memberjunction/ng-explorer-settings@5.39.0
  - @memberjunction/ng-core-entity-forms@5.39.0
  - @memberjunction/ai-core-plus@5.39.0
  - @memberjunction/core-entities@5.39.0
  - @memberjunction/ai-engine-base@5.39.0
  - @memberjunction/tag-engine-base@5.39.0
  - @memberjunction/ai-vectors-memory@5.39.0
  - @memberjunction/actions-base@5.39.0
  - @memberjunction/ng-auth-services@5.39.0
  - @memberjunction/ng-shared@5.39.0
  - @memberjunction/ng-artifacts@5.39.0
  - @memberjunction/ng-dashboard-viewer@5.39.0
  - @memberjunction/ng-file-storage@5.39.0
  - @memberjunction/communication-types@5.39.0
  - @memberjunction/entity-communications-base@5.39.0

## 5.38.0

### Patch Changes

- 60947be: Fix several entity-record save flow issues in MJ Explorer: re-key the tab and component cache when a "Create New Record" form transitions to a saved record so subsequent new-record clicks open a blank form; correct the URL-segment format used by ResourceRecordSaved so the form no longer fails to reload after save with a doubled-prefix key; wire up the previously no-op tab title refresh after save (including refreshing the Home app's dynamic nav-item label) so the user sees the latest entity name without navigating away.
- ebb0e3d: Eliminate provider.Refresh() from query save/delete paths, introduce MJQueryEntityExtended with child-relationship getters and business logic, migrate all QueryInfo consumers outside MJCore to use QueryEngine and entity types, remove dead QueryCacheManager, and replace 12 redundant RunView calls with QueryEngine cache reads. Fixes major performance bottleneck on large-entity deployments where every query save reloaded the entire metadata graph.
- Updated dependencies [6b6c321]
- Updated dependencies [4ee0b06]
- Updated dependencies [30f598d]
- Updated dependencies [748b2e7]
- Updated dependencies [ce7d2f5]
- Updated dependencies [4d2881d]
- Updated dependencies [6a571d3]
- Updated dependencies [275afda]
- Updated dependencies [d285996]
- Updated dependencies [8bd97f3]
- Updated dependencies [6a3ac36]
- Updated dependencies [918d663]
- Updated dependencies [c0b40c0]
- Updated dependencies [d5a51b3]
- Updated dependencies [b26d0ee]
- Updated dependencies [60947be]
- Updated dependencies [ebb0e3d]
  - @memberjunction/ai-core-plus@5.38.0
  - @memberjunction/core@5.38.0
  - @memberjunction/ng-core-entity-forms@5.38.0
  - @memberjunction/core-entities@5.38.0
  - @memberjunction/ng-dashboards@5.38.0
  - @memberjunction/ng-shared@5.38.0
  - @memberjunction/ng-explorer-core@5.38.0
  - @memberjunction/ng-artifacts@5.38.0
  - @memberjunction/graphql-dataprovider@5.38.0
  - @memberjunction/ai-engine-base@5.38.0
  - @memberjunction/ng-explorer-settings@5.38.0
  - @memberjunction/ai-vectors-memory@5.38.0
  - @memberjunction/actions-base@5.38.0
  - @memberjunction/ng-auth-services@5.38.0
  - @memberjunction/ng-dashboard-viewer@5.38.0
  - @memberjunction/ng-file-storage@5.38.0
  - @memberjunction/communication-types@5.38.0
  - @memberjunction/entity-communications-base@5.38.0

## 5.37.0

### Patch Changes

- Updated dependencies [dadbde9]
- Updated dependencies [22b775f]
- Updated dependencies [4f15f31]
  - @memberjunction/graphql-dataprovider@5.37.0
  - @memberjunction/ai-core-plus@5.37.0
  - @memberjunction/core@5.37.0
  - @memberjunction/core-entities@5.37.0
  - @memberjunction/ng-core-entity-forms@5.37.0
  - @memberjunction/ng-dashboards@5.37.0
  - @memberjunction/ng-explorer-core@5.37.0
  - @memberjunction/ng-explorer-settings@5.37.0
  - @memberjunction/ng-shared@5.37.0
  - @memberjunction/ng-artifacts@5.37.0
  - @memberjunction/ng-file-storage@5.37.0
  - @memberjunction/ai-engine-base@5.37.0
  - @memberjunction/ai-vectors-memory@5.37.0
  - @memberjunction/actions-base@5.37.0
  - @memberjunction/ng-auth-services@5.37.0
  - @memberjunction/ng-dashboard-viewer@5.37.0
  - @memberjunction/communication-types@5.37.0
  - @memberjunction/entity-communications-base@5.37.0

## 5.36.0

### Patch Changes

- 91036ee: Refreshable, shareable, taggable Lists with an agent-callable Actions surface.
  - New `@memberjunction/lists` core: ListOperations (delta + drop-guard + materialize/refresh/set-op), ListSharing, AudienceResolver.
  - `MJ: Lists` lineage fields (SourceViewID, SourceFilterSnapshot, LastRefreshedAt, RefreshMode, UseSnapshot) wired into Refresh-from-source.
  - GraphQL: ListOperationsResolver + GraphQLListsClient. New `SendToAudience` in communication-engine.
  - 12 new Actions covering materialize / refresh / share / invite / move / compose / resolve-audience / send-to-audience.
  - UI: Save-as-List, mixed list+view operands, compose-into-target, Shared With Me tab, invitations + audit-log dialogs, viewer-perspective gating, bulk Move/Copy with delta-confirm, tag chips + filter, list-stats sidebar, audience picker, Communications New Message page, Excel/CSV/JSON column-picker export.

- Updated dependencies [f29b7c0]
- Updated dependencies [1c0fce9]
- Updated dependencies [91036ee]
- Updated dependencies [70fce34]
- Updated dependencies [4d16916]
  - @memberjunction/graphql-dataprovider@5.36.0
  - @memberjunction/ng-dashboards@5.36.0
  - @memberjunction/ng-explorer-settings@5.36.0
  - @memberjunction/core-entities@5.36.0
  - @memberjunction/ng-explorer-core@5.36.0
  - @memberjunction/ng-core-entity-forms@5.36.0
  - @memberjunction/core@5.36.0
  - @memberjunction/ng-shared@5.36.0
  - @memberjunction/ng-artifacts@5.36.0
  - @memberjunction/ng-file-storage@5.36.0
  - @memberjunction/ng-dashboard-viewer@5.36.0
  - @memberjunction/ai-engine-base@5.36.0
  - @memberjunction/ai-core-plus@5.36.0
  - @memberjunction/actions-base@5.36.0
  - @memberjunction/communication-types@5.36.0
  - @memberjunction/entity-communications-base@5.36.0
  - @memberjunction/ai-vectors-memory@5.36.0
  - @memberjunction/ng-auth-services@5.36.0

## 5.35.0

### Patch Changes

- Updated dependencies [6fa8e13]
- Updated dependencies [ee380f7]
- Updated dependencies [31f2a7f]
- Updated dependencies [c1f1cad]
- Updated dependencies [eb54def]
- Updated dependencies [77e4782]
- Updated dependencies [32c4a02]
- Updated dependencies [9580189]
- Updated dependencies [207cba4]
- Updated dependencies [aedd4dc]
- Updated dependencies [383784c]
- Updated dependencies [ac4b9a5]
  - @memberjunction/core@5.35.0
  - @memberjunction/ng-dashboards@5.35.0
  - @memberjunction/ng-file-storage@5.35.0
  - @memberjunction/core-entities@5.35.0
  - @memberjunction/ng-core-entity-forms@5.35.0
  - @memberjunction/graphql-dataprovider@5.35.0
  - @memberjunction/ai-core-plus@5.35.0
  - @memberjunction/ng-shared@5.35.0
  - @memberjunction/ng-explorer-core@5.35.0
  - @memberjunction/ai-engine-base@5.35.0
  - @memberjunction/ai-vectors-memory@5.35.0
  - @memberjunction/actions-base@5.35.0
  - @memberjunction/ng-auth-services@5.35.0
  - @memberjunction/ng-explorer-settings@5.35.0
  - @memberjunction/ng-artifacts@5.35.0
  - @memberjunction/ng-dashboard-viewer@5.35.0
  - @memberjunction/communication-types@5.35.0
  - @memberjunction/entity-communications-base@5.35.0

## 5.34.1

### Patch Changes

- Updated dependencies [3a35358]
- Updated dependencies [8695f65]
- Updated dependencies [5abf790]
  - @memberjunction/core@5.34.1
  - @memberjunction/ng-dashboards@5.34.1
  - @memberjunction/graphql-dataprovider@5.34.1
  - @memberjunction/ai-core-plus@5.34.1
  - @memberjunction/ai-engine-base@5.34.1
  - @memberjunction/ai-vectors-memory@5.34.1
  - @memberjunction/actions-base@5.34.1
  - @memberjunction/ng-auth-services@5.34.1
  - @memberjunction/ng-core-entity-forms@5.34.1
  - @memberjunction/ng-explorer-core@5.34.1
  - @memberjunction/ng-explorer-settings@5.34.1
  - @memberjunction/ng-shared@5.34.1
  - @memberjunction/ng-artifacts@5.34.1
  - @memberjunction/ng-dashboard-viewer@5.34.1
  - @memberjunction/ng-file-storage@5.34.1
  - @memberjunction/communication-types@5.34.1
  - @memberjunction/entity-communications-base@5.34.1
  - @memberjunction/core-entities@5.34.1

## 5.34.0

### Patch Changes

- b03bfb4: Replace hardcoded colors with semantic design tokens across Angular components and shared styles, restoring correct dark-mode behavior and enabling white-labeling. Also maps the System Diagnostics PerfMon chrome (background, borders, text, controls) to MJ semantic tokens so the panel adapts to the active theme; series colors stay categorical.
- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- Updated dependencies [b03bfb4]
- Updated dependencies [7d8a0f9]
- Updated dependencies [003317f]
- Updated dependencies [11ae7e6]
- Updated dependencies [0caffca]
- Updated dependencies [cfffb6d]
- Updated dependencies [e999e0d]
- Updated dependencies [ae5cfbd]
- Updated dependencies [6d8ee1a]
- Updated dependencies [ad61267]
- Updated dependencies [72cb92e]
- Updated dependencies [e13dd99]
  - @memberjunction/ng-core-entity-forms@5.34.0
  - @memberjunction/ng-dashboards@5.34.0
  - @memberjunction/ng-explorer-core@5.34.0
  - @memberjunction/ng-artifacts@5.34.0
  - @memberjunction/ai-engine-base@5.34.0
  - @memberjunction/ai-core-plus@5.34.0
  - @memberjunction/ai-vectors-memory@5.34.0
  - @memberjunction/actions-base@5.34.0
  - @memberjunction/ng-auth-services@5.34.0
  - @memberjunction/ng-explorer-settings@5.34.0
  - @memberjunction/ng-shared@5.34.0
  - @memberjunction/ng-dashboard-viewer@5.34.0
  - @memberjunction/ng-file-storage@5.34.0
  - @memberjunction/communication-types@5.34.0
  - @memberjunction/entity-communications-base@5.34.0
  - @memberjunction/core@5.34.0
  - @memberjunction/core-entities@5.34.0
  - @memberjunction/graphql-dataprovider@5.34.0

## 5.33.0

### Patch Changes

- Updated dependencies [97ed790]
- Updated dependencies [95eb27e]
- Updated dependencies [74b0be0]
- Updated dependencies [5cc5326]
- Updated dependencies [7e4957d]
  - @memberjunction/ng-explorer-core@5.33.0
  - @memberjunction/ng-dashboards@5.33.0
  - @memberjunction/graphql-dataprovider@5.33.0
  - @memberjunction/core@5.33.0
  - @memberjunction/ng-core-entity-forms@5.33.0
  - @memberjunction/ng-explorer-settings@5.33.0
  - @memberjunction/ng-shared@5.33.0
  - @memberjunction/ng-artifacts@5.33.0
  - @memberjunction/ng-file-storage@5.33.0
  - @memberjunction/ai-engine-base@5.33.0
  - @memberjunction/ai-core-plus@5.33.0
  - @memberjunction/actions-base@5.33.0
  - @memberjunction/ng-auth-services@5.33.0
  - @memberjunction/ng-dashboard-viewer@5.33.0
  - @memberjunction/communication-types@5.33.0
  - @memberjunction/entity-communications-base@5.33.0
  - @memberjunction/core-entities@5.33.0

## 5.32.0

### Patch Changes

- Updated dependencies [a7e8b3b]
- Updated dependencies [b9c67ac]
  - @memberjunction/core@5.32.0
  - @memberjunction/ai-engine-base@5.32.0
  - @memberjunction/ai-core-plus@5.32.0
  - @memberjunction/actions-base@5.32.0
  - @memberjunction/ng-auth-services@5.32.0
  - @memberjunction/ng-core-entity-forms@5.32.0
  - @memberjunction/ng-dashboards@5.32.0
  - @memberjunction/ng-explorer-core@5.32.0
  - @memberjunction/ng-explorer-settings@5.32.0
  - @memberjunction/ng-shared@5.32.0
  - @memberjunction/ng-artifacts@5.32.0
  - @memberjunction/ng-dashboard-viewer@5.32.0
  - @memberjunction/ng-file-storage@5.32.0
  - @memberjunction/communication-types@5.32.0
  - @memberjunction/entity-communications-base@5.32.0
  - @memberjunction/graphql-dataprovider@5.32.0
  - @memberjunction/core-entities@5.32.0

## 5.31.0

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- cc2dea9: Add service worker app-shell pre-cache for MJExplorer-style apps via new shipped package `@memberjunction/ng-explorer-service-worker`. Targets ~700ms perceived warm-load improvement by serving the JS/CSS/HTML shell from a local cache on subsequent visits.

  **New package** `@memberjunction/ng-explorer-service-worker`:
  - `MJServiceWorkerModule.forRoot({ enabled, pollIntervalMs })` wraps `ServiceWorkerModule.register` with `registerWhenStable:30000`.
  - `UpdateNotificationService` — RxJS wrapper around `SwUpdate.versionUpdates`. Auto-polls every 15 minutes (default) while the tab is visible; suspends polling when hidden; fires an immediate check when the tab regains visibility. Exposes `window.__mjUpdateNotificationService__` debug hook for ops/QA console use.
  - `<mj-update-notification>` standalone toast — slide-up entrance, pulsing brand-tinted icon, two-line title/subtitle, "Reload now" + "Later" + × close. All MJ design tokens, `prefers-reduced-motion` aware.
  - `ngsw-config.json` shipped at the package root — pre-tuned (app-shell prefetch, lazy assets, GraphQL/auth/MSAL exclusions). Cache strategy updates flow to consumers via `npm update`.

  **Wired into `@memberjunction/ng-explorer-app`**: `MJExplorerAppModule.forRoot(environment)` now internally calls `MJServiceWorkerModule.forRoot({ enabled: production && enableServiceWorker })` and renders `<mj-update-notification />` in the shell. Consumers get SW + UI transparently — no `app.module.ts` / `app.component.ts` edits required. Adds `@memberjunction/ng-explorer-service-worker` as a regular dep (transitively pulls in `@angular/service-worker`).

  **Typed kill switch**: `enableServiceWorker?: boolean` added to `MJEnvironmentConfig` in `@memberjunction/ng-bootstrap` with JSDoc. When false (default) or `production: false`, no SW is registered — app behaves exactly as today. Combined gate is `production && enableServiceWorker`.

  **Consumer enablement (two opt-in edits, both required)**:
  1. `angular.json` production config: `"serviceWorker": "../../node_modules/@memberjunction/ng-explorer-service-worker/ngsw-config.json"`
  2. `environment.ts`: `enableServiceWorker: true`

  Either omitted = no SW. No code changes required in MJExplorer or any downstream consumer.

  **Safety**: Single-line kill switch in `environment.ts` plus removal of the `serviceWorker` line from `angular.json` fully disables the system. Worst-case incident response is one config flip + redeploy. Failure mode is bounded — users see the previous working version until reload.

  **Verified end-to-end locally** across multiple successive prod-build cycles: SW registration, asset caching, manifest detection on tab refocus, manual `checkForUpdate()` from console, downloaded-version waiting state, reload-to-activate, wipe-and-reinstall recovery. 11 unit tests cover the service. See plan doc `plans/service-worker-app-shell.md` for design rationale, mermaid diagrams, and honest pros/cons review.

  Remaining work (post-merge, tracked in plan doc): ops runbook, cross-browser smoke (Safari iOS, Firefox, Edge), staged production rollout, copy cleanup of `(test build #N)` markers left in toast text from verification cycles.

- Updated dependencies [fc8b9b8]
- Updated dependencies [cde4d2c]
- Updated dependencies [7ed7a4b]
- Updated dependencies [60e7541]
- Updated dependencies [18be074]
- Updated dependencies [17b8087]
- Updated dependencies [6779c1e]
- Updated dependencies [c8b6f8a]
- Updated dependencies [de34786]
- Updated dependencies [5db36d9]
- Updated dependencies [0e3365f]
  - @memberjunction/core-entities@5.31.0
  - @memberjunction/graphql-dataprovider@5.31.0
  - @memberjunction/ng-dashboards@5.31.0
  - @memberjunction/ng-core-entity-forms@5.31.0
  - @memberjunction/ai-engine-base@5.31.0
  - @memberjunction/ai-core-plus@5.31.0
  - @memberjunction/actions-base@5.31.0
  - @memberjunction/ng-auth-services@5.31.0
  - @memberjunction/ng-explorer-core@5.31.0
  - @memberjunction/ng-explorer-settings@5.31.0
  - @memberjunction/ng-shared@5.31.0
  - @memberjunction/ng-artifacts@5.31.0
  - @memberjunction/ng-dashboard-viewer@5.31.0
  - @memberjunction/ng-file-storage@5.31.0
  - @memberjunction/communication-types@5.31.0
  - @memberjunction/entity-communications-base@5.31.0
  - @memberjunction/core@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/ai-engine-base@5.30.1
- @memberjunction/ai-core-plus@5.30.1
- @memberjunction/actions-base@5.30.1
- @memberjunction/ng-auth-services@5.30.1
- @memberjunction/ng-core-entity-forms@5.30.1
- @memberjunction/ng-dashboards@5.30.1
- @memberjunction/ng-explorer-core@5.30.1
- @memberjunction/ng-explorer-settings@5.30.1
- @memberjunction/ng-shared@5.30.1
- @memberjunction/ng-artifacts@5.30.1
- @memberjunction/ng-dashboard-viewer@5.30.1
- @memberjunction/ng-file-storage@5.30.1
- @memberjunction/communication-types@5.30.1
- @memberjunction/entity-communications-base@5.30.1
- @memberjunction/graphql-dataprovider@5.30.1
- @memberjunction/core@5.30.1
- @memberjunction/core-entities@5.30.1

## 5.30.0

### Patch Changes

- c199f3b: Phase 2 of the unified permissions architecture: introduces the `IPermissionProvider` interface with 9 domain providers (Entity, Application Role, Dashboard, Resource, Artifact, AI Agent, Collection, Query, Access Control Rule) aggregated by a new `PermissionEngine` singleton, adds explicit Allow/Deny support to `EntityPermission`, and ships the Permissions admin dashboard. Includes migrations for the Permission Domain catalog, EntityPermission.Type column, Dashboard FK cascade delete, ResourcePermission.SharedByUserID, and UI role permission fixes.
- Updated dependencies [735a618]
- Updated dependencies [8980b38]
- Updated dependencies [c2c5892]
- Updated dependencies [11df18d]
- Updated dependencies [68bf87f]
- Updated dependencies [963f2df]
- Updated dependencies [4729398]
- Updated dependencies [9154ac7]
- Updated dependencies [b1f32a4]
- Updated dependencies [a00af98]
- Updated dependencies [c199f3b]
- Updated dependencies [216ddc3]
  - @memberjunction/ng-dashboards@5.30.0
  - @memberjunction/ng-core-entity-forms@5.30.0
  - @memberjunction/core-entities@5.30.0
  - @memberjunction/ng-dashboard-viewer@5.30.0
  - @memberjunction/core@5.30.0
  - @memberjunction/actions-base@5.30.0
  - @memberjunction/ai-core-plus@5.30.0
  - @memberjunction/graphql-dataprovider@5.30.0
  - @memberjunction/ai-engine-base@5.30.0
  - @memberjunction/ng-artifacts@5.30.0
  - @memberjunction/ng-explorer-core@5.30.0
  - @memberjunction/ng-explorer-settings@5.30.0
  - @memberjunction/ng-shared@5.30.0
  - @memberjunction/ng-file-storage@5.30.0
  - @memberjunction/communication-types@5.30.0
  - @memberjunction/entity-communications-base@5.30.0
  - @memberjunction/ng-auth-services@5.30.0

## 5.29.0

### Patch Changes

- 5c7a57f: Add in-app feedback system with mj-dialog UI, GitHub App authentication for issue creation, and shell header integration. Feedback submissions create formatted GitHub issues with labels, severity, environment info, and browser details.
- Updated dependencies [5c7a57f]
- Updated dependencies [e02e24e]
- Updated dependencies [5585961]
- Updated dependencies [7006276]
- Updated dependencies [90a0fec]
  - @memberjunction/ng-explorer-core@5.29.0
  - @memberjunction/core@5.29.0
  - @memberjunction/ng-dashboards@5.29.0
  - @memberjunction/ng-core-entity-forms@5.29.0
  - @memberjunction/ng-file-storage@5.29.0
  - @memberjunction/core-entities@5.29.0
  - @memberjunction/ai-engine-base@5.29.0
  - @memberjunction/ai-core-plus@5.29.0
  - @memberjunction/actions-base@5.29.0
  - @memberjunction/ng-auth-services@5.29.0
  - @memberjunction/ng-explorer-settings@5.29.0
  - @memberjunction/ng-shared@5.29.0
  - @memberjunction/ng-artifacts@5.29.0
  - @memberjunction/ng-dashboard-viewer@5.29.0
  - @memberjunction/communication-types@5.29.0
  - @memberjunction/entity-communications-base@5.29.0
  - @memberjunction/graphql-dataprovider@5.29.0

## 5.28.0

### Patch Changes

- Updated dependencies [2542615]
- Updated dependencies [115e4da]
  - @memberjunction/ng-dashboards@5.28.0
  - @memberjunction/ng-shared@5.28.0
  - @memberjunction/core@5.28.0
  - @memberjunction/core-entities@5.28.0
  - @memberjunction/ng-explorer-core@5.28.0
  - @memberjunction/ng-core-entity-forms@5.28.0
  - @memberjunction/ng-explorer-settings@5.28.0
  - @memberjunction/ng-file-storage@5.28.0
  - @memberjunction/ai-engine-base@5.28.0
  - @memberjunction/ai-core-plus@5.28.0
  - @memberjunction/actions-base@5.28.0
  - @memberjunction/ng-auth-services@5.28.0
  - @memberjunction/ng-artifacts@5.28.0
  - @memberjunction/ng-dashboard-viewer@5.28.0
  - @memberjunction/communication-types@5.28.0
  - @memberjunction/entity-communications-base@5.28.0
  - @memberjunction/graphql-dataprovider@5.28.0

## 5.27.1

### Patch Changes

- Updated dependencies [d18aa6c]
- Updated dependencies [6c39ff0]
  - @memberjunction/ng-dashboard-viewer@5.27.1
  - @memberjunction/graphql-dataprovider@5.27.1
  - @memberjunction/ng-explorer-core@5.27.1
  - @memberjunction/ai-engine-base@5.27.1
  - @memberjunction/ai-core-plus@5.27.1
  - @memberjunction/actions-base@5.27.1
  - @memberjunction/ng-auth-services@5.27.1
  - @memberjunction/ng-core-entity-forms@5.27.1
  - @memberjunction/ng-dashboards@5.27.1
  - @memberjunction/ng-explorer-settings@5.27.1
  - @memberjunction/ng-shared@5.27.1
  - @memberjunction/ng-artifacts@5.27.1
  - @memberjunction/ng-file-storage@5.27.1
  - @memberjunction/communication-types@5.27.1
  - @memberjunction/entity-communications-base@5.27.1
  - @memberjunction/core@5.27.1
  - @memberjunction/core-entities@5.27.1

## 5.27.0

### Patch Changes

- Updated dependencies [348decb]
- Updated dependencies [4357090]
- Updated dependencies [6fd2886]
  - @memberjunction/ng-dashboards@5.27.0
  - @memberjunction/ng-explorer-core@5.27.0
  - @memberjunction/ng-core-entity-forms@5.27.0
  - @memberjunction/ng-artifacts@5.27.0
  - @memberjunction/ng-dashboard-viewer@5.27.0
  - @memberjunction/ai-engine-base@5.27.0
  - @memberjunction/ai-core-plus@5.27.0
  - @memberjunction/actions-base@5.27.0
  - @memberjunction/ng-auth-services@5.27.0
  - @memberjunction/ng-explorer-settings@5.27.0
  - @memberjunction/ng-shared@5.27.0
  - @memberjunction/ng-file-storage@5.27.0
  - @memberjunction/communication-types@5.27.0
  - @memberjunction/entity-communications-base@5.27.0
  - @memberjunction/graphql-dataprovider@5.27.0
  - @memberjunction/core@5.27.0
  - @memberjunction/core-entities@5.27.0

## 5.26.0

### Patch Changes

- Updated dependencies [55de456]
- Updated dependencies [a1002f4]
  - @memberjunction/core-entities@5.26.0
  - @memberjunction/ng-core-entity-forms@5.26.0
  - @memberjunction/ng-dashboard-viewer@5.26.0
  - @memberjunction/ng-dashboards@5.26.0
  - @memberjunction/core@5.26.0
  - @memberjunction/ai-engine-base@5.26.0
  - @memberjunction/ai-core-plus@5.26.0
  - @memberjunction/actions-base@5.26.0
  - @memberjunction/ng-explorer-core@5.26.0
  - @memberjunction/ng-explorer-settings@5.26.0
  - @memberjunction/ng-shared@5.26.0
  - @memberjunction/ng-artifacts@5.26.0
  - @memberjunction/ng-file-storage@5.26.0
  - @memberjunction/communication-types@5.26.0
  - @memberjunction/entity-communications-base@5.26.0
  - @memberjunction/graphql-dataprovider@5.26.0
  - @memberjunction/ng-auth-services@5.26.0

## 5.25.0

### Patch Changes

- Updated dependencies [fc8cd52]
- Updated dependencies [a24ff53]
- Updated dependencies [d6370e8]
- Updated dependencies [008a62d]
- Updated dependencies [7ddf732]
- Updated dependencies [5e2a64f]
- Updated dependencies [1eb9f6e]
- Updated dependencies [cbcf477]
  - @memberjunction/core@5.25.0
  - @memberjunction/core-entities@5.25.0
  - @memberjunction/graphql-dataprovider@5.25.0
  - @memberjunction/ng-core-entity-forms@5.25.0
  - @memberjunction/ng-dashboards@5.25.0
  - @memberjunction/ng-explorer-core@5.25.0
  - @memberjunction/ng-dashboard-viewer@5.25.0
  - @memberjunction/ng-artifacts@5.25.0
  - @memberjunction/ai-engine-base@5.25.0
  - @memberjunction/ai-core-plus@5.25.0
  - @memberjunction/actions-base@5.25.0
  - @memberjunction/ng-auth-services@5.25.0
  - @memberjunction/ng-explorer-settings@5.25.0
  - @memberjunction/ng-shared@5.25.0
  - @memberjunction/ng-file-storage@5.25.0
  - @memberjunction/communication-types@5.25.0
  - @memberjunction/entity-communications-base@5.25.0

## 5.24.0

### Minor Changes

- c318a0c: metadata + migrations in this PR == minor

### Patch Changes

- Updated dependencies [c318a0c]
- Updated dependencies [3a35955]
- Updated dependencies [1912726]
  - @memberjunction/ai-core-plus@5.24.0
  - @memberjunction/ng-explorer-core@5.24.0
  - @memberjunction/graphql-dataprovider@5.24.0
  - @memberjunction/core@5.24.0
  - @memberjunction/core-entities@5.24.0
  - @memberjunction/ng-auth-services@5.24.0
  - @memberjunction/ng-dashboards@5.24.0
  - @memberjunction/ng-artifacts@5.24.0
  - @memberjunction/ai-engine-base@5.24.0
  - @memberjunction/ng-core-entity-forms@5.24.0
  - @memberjunction/ng-explorer-settings@5.24.0
  - @memberjunction/ng-shared@5.24.0
  - @memberjunction/ng-file-storage@5.24.0
  - @memberjunction/actions-base@5.24.0
  - @memberjunction/ng-dashboard-viewer@5.24.0
  - @memberjunction/communication-types@5.24.0
  - @memberjunction/entity-communications-base@5.24.0

## 5.23.0

### Patch Changes

- Updated dependencies [247df16]
- Updated dependencies [9250070]
- Updated dependencies [513b20c]
- Updated dependencies [44bc22b]
- Updated dependencies [1d1e02e]
- Updated dependencies [c17be20]
  - @memberjunction/core@5.23.0
  - @memberjunction/ng-dashboards@5.23.0
  - @memberjunction/ng-explorer-core@5.23.0
  - @memberjunction/ng-artifacts@5.23.0
  - @memberjunction/ng-dashboard-viewer@5.23.0
  - @memberjunction/graphql-dataprovider@5.23.0
  - @memberjunction/core-entities@5.23.0
  - @memberjunction/ai-core-plus@5.23.0
  - @memberjunction/ai-engine-base@5.23.0
  - @memberjunction/actions-base@5.23.0
  - @memberjunction/ng-auth-services@5.23.0
  - @memberjunction/ng-core-entity-forms@5.23.0
  - @memberjunction/ng-explorer-settings@5.23.0
  - @memberjunction/ng-shared@5.23.0
  - @memberjunction/ng-file-storage@5.23.0
  - @memberjunction/communication-types@5.23.0
  - @memberjunction/entity-communications-base@5.23.0

## 5.22.0

### Minor Changes

- a42aba6: metadata

### Patch Changes

- Updated dependencies [0b23772]
- Updated dependencies [cf91278]
- Updated dependencies [6a5093b]
- Updated dependencies [e123e4b]
- Updated dependencies [e89c3bc]
- Updated dependencies [e5993ff]
- Updated dependencies [f2a6bec]
  - @memberjunction/ai-core-plus@5.22.0
  - @memberjunction/ng-dashboards@5.22.0
  - @memberjunction/core@5.22.0
  - @memberjunction/ng-explorer-core@5.22.0
  - @memberjunction/ng-artifacts@5.22.0
  - @memberjunction/ng-dashboard-viewer@5.22.0
  - @memberjunction/ai-engine-base@5.22.0
  - @memberjunction/ng-core-entity-forms@5.22.0
  - @memberjunction/graphql-dataprovider@5.22.0
  - @memberjunction/actions-base@5.22.0
  - @memberjunction/ng-auth-services@5.22.0
  - @memberjunction/ng-explorer-settings@5.22.0
  - @memberjunction/ng-shared@5.22.0
  - @memberjunction/ng-file-storage@5.22.0
  - @memberjunction/communication-types@5.22.0
  - @memberjunction/entity-communications-base@5.22.0
  - @memberjunction/core-entities@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [c7dfb20]
- Updated dependencies [76cd2bc]
  - @memberjunction/core@5.21.0
  - @memberjunction/ai-core-plus@5.21.0
  - @memberjunction/ai-engine-base@5.21.0
  - @memberjunction/actions-base@5.21.0
  - @memberjunction/ng-auth-services@5.21.0
  - @memberjunction/ng-core-entity-forms@5.21.0
  - @memberjunction/ng-dashboards@5.21.0
  - @memberjunction/ng-explorer-core@5.21.0
  - @memberjunction/ng-explorer-settings@5.21.0
  - @memberjunction/ng-shared@5.21.0
  - @memberjunction/ng-artifacts@5.21.0
  - @memberjunction/ng-dashboard-viewer@5.21.0
  - @memberjunction/ng-file-storage@5.21.0
  - @memberjunction/communication-types@5.21.0
  - @memberjunction/entity-communications-base@5.21.0
  - @memberjunction/graphql-dataprovider@5.21.0
  - @memberjunction/core-entities@5.21.0

## 5.20.0

### Patch Changes

- Updated dependencies [2298f8a]
  - @memberjunction/core@5.20.0
  - @memberjunction/ai-engine-base@5.20.0
  - @memberjunction/ai-core-plus@5.20.0
  - @memberjunction/actions-base@5.20.0
  - @memberjunction/ng-auth-services@5.20.0
  - @memberjunction/ng-core-entity-forms@5.20.0
  - @memberjunction/ng-dashboards@5.20.0
  - @memberjunction/ng-explorer-core@5.20.0
  - @memberjunction/ng-explorer-settings@5.20.0
  - @memberjunction/ng-shared@5.20.0
  - @memberjunction/ng-artifacts@5.20.0
  - @memberjunction/ng-dashboard-viewer@5.20.0
  - @memberjunction/ng-file-storage@5.20.0
  - @memberjunction/communication-types@5.20.0
  - @memberjunction/entity-communications-base@5.20.0
  - @memberjunction/graphql-dataprovider@5.20.0
  - @memberjunction/core-entities@5.20.0

## 5.19.0

### Patch Changes

- @memberjunction/ai-engine-base@5.19.0
- @memberjunction/ai-core-plus@5.19.0
- @memberjunction/actions-base@5.19.0
- @memberjunction/ng-auth-services@5.19.0
- @memberjunction/ng-core-entity-forms@5.19.0
- @memberjunction/ng-dashboards@5.19.0
- @memberjunction/ng-explorer-core@5.19.0
- @memberjunction/ng-explorer-settings@5.19.0
- @memberjunction/ng-shared@5.19.0
- @memberjunction/ng-artifacts@5.19.0
- @memberjunction/ng-dashboard-viewer@5.19.0
- @memberjunction/ng-file-storage@5.19.0
- @memberjunction/communication-types@5.19.0
- @memberjunction/entity-communications-base@5.19.0
- @memberjunction/graphql-dataprovider@5.19.0
- @memberjunction/core@5.19.0
- @memberjunction/core-entities@5.19.0

## 5.18.0

### Patch Changes

- 931740a: Fix SQLParser to extract parameters from Jinja2 control flow conditions ({% if %}/{% elif %}) and remove hardcoded golden-queries reusability check from QueryEntityServer.
- Updated dependencies [322dac6]
- Updated dependencies [ee4bf94]
  - @memberjunction/ai-core-plus@5.18.0
  - @memberjunction/ng-core-entity-forms@5.18.0
  - @memberjunction/ai-engine-base@5.18.0
  - @memberjunction/ng-dashboards@5.18.0
  - @memberjunction/ng-explorer-core@5.18.0
  - @memberjunction/graphql-dataprovider@5.18.0
  - @memberjunction/ng-artifacts@5.18.0
  - @memberjunction/ng-shared@5.18.0
  - @memberjunction/ng-explorer-settings@5.18.0
  - @memberjunction/ng-file-storage@5.18.0
  - @memberjunction/ng-dashboard-viewer@5.18.0
  - @memberjunction/actions-base@5.18.0
  - @memberjunction/ng-auth-services@5.18.0
  - @memberjunction/communication-types@5.18.0
  - @memberjunction/entity-communications-base@5.18.0
  - @memberjunction/core@5.18.0
  - @memberjunction/core-entities@5.18.0

## 5.17.0

### Patch Changes

- Updated dependencies [bbfbf5e]
- Updated dependencies [001fd3e]
- Updated dependencies [9881045]
  - @memberjunction/graphql-dataprovider@5.17.0
  - @memberjunction/ng-core-entity-forms@5.17.0
  - @memberjunction/core@5.17.0
  - @memberjunction/ng-dashboards@5.17.0
  - @memberjunction/ng-explorer-core@5.17.0
  - @memberjunction/ng-explorer-settings@5.17.0
  - @memberjunction/ng-shared@5.17.0
  - @memberjunction/ng-file-storage@5.17.0
  - @memberjunction/ai-engine-base@5.17.0
  - @memberjunction/ai-core-plus@5.17.0
  - @memberjunction/actions-base@5.17.0
  - @memberjunction/ng-auth-services@5.17.0
  - @memberjunction/ng-artifacts@5.17.0
  - @memberjunction/ng-dashboard-viewer@5.17.0
  - @memberjunction/communication-types@5.17.0
  - @memberjunction/entity-communications-base@5.17.0
  - @memberjunction/core-entities@5.17.0

## 5.16.0

### Patch Changes

- Updated dependencies [2387400]
- Updated dependencies [179a4ce]
- Updated dependencies [11dba07]
  - @memberjunction/core@5.16.0
  - @memberjunction/graphql-dataprovider@5.16.0
  - @memberjunction/ai-engine-base@5.16.0
  - @memberjunction/ai-core-plus@5.16.0
  - @memberjunction/actions-base@5.16.0
  - @memberjunction/ng-auth-services@5.16.0
  - @memberjunction/ng-core-entity-forms@5.16.0
  - @memberjunction/ng-dashboards@5.16.0
  - @memberjunction/ng-explorer-core@5.16.0
  - @memberjunction/ng-explorer-settings@5.16.0
  - @memberjunction/ng-shared@5.16.0
  - @memberjunction/ng-artifacts@5.16.0
  - @memberjunction/ng-dashboard-viewer@5.16.0
  - @memberjunction/ng-file-storage@5.16.0
  - @memberjunction/communication-types@5.16.0
  - @memberjunction/entity-communications-base@5.16.0
  - @memberjunction/core-entities@5.16.0

## 5.15.0

### Patch Changes

- Updated dependencies [662d56b]
- Updated dependencies [d01f697]
- Updated dependencies [c3e8b94]
  - @memberjunction/ng-core-entity-forms@5.15.0
  - @memberjunction/core@5.15.0
  - @memberjunction/ai-core-plus@5.15.0
  - @memberjunction/ng-dashboards@5.15.0
  - @memberjunction/ai-engine-base@5.15.0
  - @memberjunction/actions-base@5.15.0
  - @memberjunction/ng-auth-services@5.15.0
  - @memberjunction/ng-explorer-core@5.15.0
  - @memberjunction/ng-explorer-settings@5.15.0
  - @memberjunction/ng-shared@5.15.0
  - @memberjunction/ng-artifacts@5.15.0
  - @memberjunction/ng-dashboard-viewer@5.15.0
  - @memberjunction/ng-file-storage@5.15.0
  - @memberjunction/communication-types@5.15.0
  - @memberjunction/entity-communications-base@5.15.0
  - @memberjunction/graphql-dataprovider@5.15.0
  - @memberjunction/core-entities@5.15.0

## 5.14.0

### Patch Changes

- Updated dependencies [8fe1124]
- Updated dependencies [69b5af4]
- Updated dependencies [140fc6d]
- Updated dependencies [6489cd8]
  - @memberjunction/ng-auth-services@5.14.0
  - @memberjunction/core@5.14.0
  - @memberjunction/graphql-dataprovider@5.14.0
  - @memberjunction/actions-base@5.14.0
  - @memberjunction/ng-explorer-core@5.14.0
  - @memberjunction/ai-engine-base@5.14.0
  - @memberjunction/ai-core-plus@5.14.0
  - @memberjunction/ng-core-entity-forms@5.14.0
  - @memberjunction/ng-dashboards@5.14.0
  - @memberjunction/ng-explorer-settings@5.14.0
  - @memberjunction/ng-shared@5.14.0
  - @memberjunction/ng-artifacts@5.14.0
  - @memberjunction/ng-dashboard-viewer@5.14.0
  - @memberjunction/ng-file-storage@5.14.0
  - @memberjunction/communication-types@5.14.0
  - @memberjunction/entity-communications-base@5.14.0
  - @memberjunction/core-entities@5.14.0

## 5.13.0

### Patch Changes

- Updated dependencies [f72b538]
- Updated dependencies [1bb9b86]
- Updated dependencies [d0d9eba]
  - @memberjunction/core@5.13.0
  - @memberjunction/ng-core-entity-forms@5.13.0
  - @memberjunction/ng-explorer-core@5.13.0
  - @memberjunction/ng-dashboards@5.13.0
  - @memberjunction/ai-engine-base@5.13.0
  - @memberjunction/ai-core-plus@5.13.0
  - @memberjunction/actions-base@5.13.0
  - @memberjunction/ng-auth-services@5.13.0
  - @memberjunction/ng-explorer-settings@5.13.0
  - @memberjunction/ng-shared@5.13.0
  - @memberjunction/ng-artifacts@5.13.0
  - @memberjunction/ng-dashboard-viewer@5.13.0
  - @memberjunction/ng-file-storage@5.13.0
  - @memberjunction/communication-types@5.13.0
  - @memberjunction/entity-communications-base@5.13.0
  - @memberjunction/graphql-dataprovider@5.13.0
  - @memberjunction/core-entities@5.13.0

## 5.12.0

### Minor Changes

- 1e5d181: migration

### Patch Changes

- a57b8d5: Migrate all hardcoded CSS colors to design tokens for dark mode and white-label support. Introduces `--mj-*` semantic CSS custom properties in `_tokens.scss` with full `[data-theme="dark"]` overrides. Migrates 1,544 of 1,659 hardcoded hex values (93%) across 72+ CSS files to semantic tokens. Adds logo token system (`--mj-logo-mark`, `--mj-logo-color`) for themeable branding. Fixes dark mode theming for CodeMirror, AG Grid v35, and Kendo popups. No API or behavioral changes — CSS only.
- e87d153: design tokens phase 1
- 7def002: Fix ExternalChangeDetection unquoted string IDs and log spam, add /healthcheck endpoint before auth middleware, return TechnicalDescription in CreateQuery/UpdateQuery mutations, and improve MJCLI config validation errors with env var hints
- Updated dependencies [05f19ff]
- Updated dependencies [a57b8d5]
- Updated dependencies [e87d153]
- Updated dependencies [7def002]
- Updated dependencies [d92502e]
- Updated dependencies [1567293]
- Updated dependencies [1e5d181]
  - @memberjunction/core@5.12.0
  - @memberjunction/ng-artifacts@5.12.0
  - @memberjunction/ng-core-entity-forms@5.12.0
  - @memberjunction/ng-dashboards@5.12.0
  - @memberjunction/ng-explorer-core@5.12.0
  - @memberjunction/ng-explorer-settings@5.12.0
  - @memberjunction/ng-dashboard-viewer@5.12.0
  - @memberjunction/ng-file-storage@5.12.0
  - @memberjunction/graphql-dataprovider@5.12.0
  - @memberjunction/core-entities@5.12.0
  - @memberjunction/ai-engine-base@5.12.0
  - @memberjunction/ai-core-plus@5.12.0
  - @memberjunction/actions-base@5.12.0
  - @memberjunction/ng-auth-services@5.12.0
  - @memberjunction/ng-shared@5.12.0
  - @memberjunction/communication-types@5.12.0
  - @memberjunction/entity-communications-base@5.12.0

## 5.11.0

### Patch Changes

- Updated dependencies [a4c3c81]
- Updated dependencies [fc2bd47]
- Updated dependencies [457afcf]
  - @memberjunction/graphql-dataprovider@5.11.0
  - @memberjunction/core@5.11.0
  - @memberjunction/ng-explorer-core@5.11.0
  - @memberjunction/ng-core-entity-forms@5.11.0
  - @memberjunction/ng-dashboards@5.11.0
  - @memberjunction/ng-artifacts@5.11.0
  - @memberjunction/ng-dashboard-viewer@5.11.0
  - @memberjunction/ng-explorer-settings@5.11.0
  - @memberjunction/ng-shared@5.11.0
  - @memberjunction/ng-file-storage@5.11.0
  - @memberjunction/ai-engine-base@5.11.0
  - @memberjunction/ai-core-plus@5.11.0
  - @memberjunction/actions-base@5.11.0
  - @memberjunction/ng-auth-services@5.11.0
  - @memberjunction/communication-types@5.11.0
  - @memberjunction/entity-communications-base@5.11.0
  - @memberjunction/core-entities@5.11.0

## 5.10.1

### Patch Changes

- @memberjunction/ai-engine-base@5.10.1
- @memberjunction/ai-core-plus@5.10.1
- @memberjunction/actions-base@5.10.1
- @memberjunction/ng-auth-services@5.10.1
- @memberjunction/ng-core-entity-forms@5.10.1
- @memberjunction/ng-dashboards@5.10.1
- @memberjunction/ng-explorer-core@5.10.1
- @memberjunction/ng-explorer-settings@5.10.1
- @memberjunction/ng-shared@5.10.1
- @memberjunction/ng-artifacts@5.10.1
- @memberjunction/ng-dashboard-viewer@5.10.1
- @memberjunction/ng-file-storage@5.10.1
- @memberjunction/communication-types@5.10.1
- @memberjunction/entity-communications-base@5.10.1
- @memberjunction/graphql-dataprovider@5.10.1
- @memberjunction/core@5.10.1
- @memberjunction/core-entities@5.10.1

## 5.10.0

### Patch Changes

- Updated dependencies [f2df653]
- Updated dependencies [3df5e4b]
- Updated dependencies [4e298b7]
- Updated dependencies [98e9f15]
- Updated dependencies [5ce18ff]
- Updated dependencies [75dd36b]
  - @memberjunction/core@5.10.0
  - @memberjunction/core-entities@5.10.0
  - @memberjunction/ng-core-entity-forms@5.10.0
  - @memberjunction/ng-dashboards@5.10.0
  - @memberjunction/graphql-dataprovider@5.10.0
  - @memberjunction/ai-engine-base@5.10.0
  - @memberjunction/ai-core-plus@5.10.0
  - @memberjunction/actions-base@5.10.0
  - @memberjunction/ng-auth-services@5.10.0
  - @memberjunction/ng-explorer-core@5.10.0
  - @memberjunction/ng-explorer-settings@5.10.0
  - @memberjunction/ng-shared@5.10.0
  - @memberjunction/ng-artifacts@5.10.0
  - @memberjunction/ng-dashboard-viewer@5.10.0
  - @memberjunction/ng-file-storage@5.10.0
  - @memberjunction/communication-types@5.10.0
  - @memberjunction/entity-communications-base@5.10.0

## 5.9.0

### Patch Changes

- Updated dependencies [c6a0df2]
- Updated dependencies [194ddf2]
  - @memberjunction/core-entities@5.9.0
  - @memberjunction/core@5.9.0
  - @memberjunction/ai-engine-base@5.9.0
  - @memberjunction/ai-core-plus@5.9.0
  - @memberjunction/actions-base@5.9.0
  - @memberjunction/ng-core-entity-forms@5.9.0
  - @memberjunction/ng-dashboards@5.9.0
  - @memberjunction/ng-explorer-core@5.9.0
  - @memberjunction/ng-explorer-settings@5.9.0
  - @memberjunction/ng-shared@5.9.0
  - @memberjunction/ng-artifacts@5.9.0
  - @memberjunction/ng-dashboard-viewer@5.9.0
  - @memberjunction/ng-file-storage@5.9.0
  - @memberjunction/communication-types@5.9.0
  - @memberjunction/entity-communications-base@5.9.0
  - @memberjunction/graphql-dataprovider@5.9.0
  - @memberjunction/ng-auth-services@5.9.0

## 5.8.0

### Patch Changes

- Updated dependencies [de9f2c0]
- Updated dependencies [0753249]
  - @memberjunction/graphql-dataprovider@5.8.0
  - @memberjunction/core@5.8.0
  - @memberjunction/ng-core-entity-forms@5.8.0
  - @memberjunction/ng-dashboards@5.8.0
  - @memberjunction/ng-explorer-core@5.8.0
  - @memberjunction/ng-explorer-settings@5.8.0
  - @memberjunction/ng-shared@5.8.0
  - @memberjunction/ng-file-storage@5.8.0
  - @memberjunction/ai-engine-base@5.8.0
  - @memberjunction/ai-core-plus@5.8.0
  - @memberjunction/actions-base@5.8.0
  - @memberjunction/ng-auth-services@5.8.0
  - @memberjunction/ng-artifacts@5.8.0
  - @memberjunction/ng-dashboard-viewer@5.8.0
  - @memberjunction/communication-types@5.8.0
  - @memberjunction/entity-communications-base@5.8.0
  - @memberjunction/core-entities@5.8.0

## 5.7.0

### Patch Changes

- Updated dependencies [f52e156]
- Updated dependencies [642c4df]
  - @memberjunction/ng-artifacts@5.7.0
  - @memberjunction/core@5.7.0
  - @memberjunction/ai-engine-base@5.7.0
  - @memberjunction/ai-core-plus@5.7.0
  - @memberjunction/ng-core-entity-forms@5.7.0
  - @memberjunction/core-entities@5.7.0
  - @memberjunction/ng-explorer-core@5.7.0
  - @memberjunction/ng-dashboard-viewer@5.7.0
  - @memberjunction/actions-base@5.7.0
  - @memberjunction/ng-auth-services@5.7.0
  - @memberjunction/ng-dashboards@5.7.0
  - @memberjunction/ng-explorer-settings@5.7.0
  - @memberjunction/ng-shared@5.7.0
  - @memberjunction/ng-file-storage@5.7.0
  - @memberjunction/communication-types@5.7.0
  - @memberjunction/entity-communications-base@5.7.0
  - @memberjunction/graphql-dataprovider@5.7.0

## 5.6.0

### Patch Changes

- Updated dependencies [4547d05]
- Updated dependencies [d24a7ff]
- Updated dependencies [76eaabc]
  - @memberjunction/core@5.6.0
  - @memberjunction/ng-explorer-core@5.6.0
  - @memberjunction/ng-dashboards@5.6.0
  - @memberjunction/graphql-dataprovider@5.6.0
  - @memberjunction/ai-engine-base@5.6.0
  - @memberjunction/ai-core-plus@5.6.0
  - @memberjunction/actions-base@5.6.0
  - @memberjunction/ng-auth-services@5.6.0
  - @memberjunction/ng-core-entity-forms@5.6.0
  - @memberjunction/ng-explorer-settings@5.6.0
  - @memberjunction/ng-shared@5.6.0
  - @memberjunction/ng-artifacts@5.6.0
  - @memberjunction/ng-dashboard-viewer@5.6.0
  - @memberjunction/ng-file-storage@5.6.0
  - @memberjunction/communication-types@5.6.0
  - @memberjunction/entity-communications-base@5.6.0
  - @memberjunction/core-entities@5.6.0

## 5.5.0

### Patch Changes

- df2457c: no migration, just small code changes
- Updated dependencies [2b1d842]
- Updated dependencies [a1648c5]
- Updated dependencies [7ca2459]
- Updated dependencies [ee9f788]
- Updated dependencies [df2457c]
- Updated dependencies [6421543]
  - @memberjunction/core@5.5.0
  - @memberjunction/graphql-dataprovider@5.5.0
  - @memberjunction/ng-core-entity-forms@5.5.0
  - @memberjunction/ng-explorer-core@5.5.0
  - @memberjunction/ng-dashboards@5.5.0
  - @memberjunction/core-entities@5.5.0
  - @memberjunction/ai-engine-base@5.5.0
  - @memberjunction/ai-core-plus@5.5.0
  - @memberjunction/actions-base@5.5.0
  - @memberjunction/ng-auth-services@5.5.0
  - @memberjunction/ng-explorer-settings@5.5.0
  - @memberjunction/ng-shared@5.5.0
  - @memberjunction/ng-artifacts@5.5.0
  - @memberjunction/ng-dashboard-viewer@5.5.0
  - @memberjunction/ng-file-storage@5.5.0
  - @memberjunction/communication-types@5.5.0
  - @memberjunction/entity-communications-base@5.5.0

## 5.4.1

### Patch Changes

- Updated dependencies [8789e86]
  - @memberjunction/ng-shared@5.4.1
  - @memberjunction/ng-core-entity-forms@5.4.1
  - @memberjunction/ng-explorer-core@5.4.1
  - @memberjunction/ng-explorer-settings@5.4.1
  - @memberjunction/ng-dashboards@5.4.1
  - @memberjunction/ng-file-storage@5.4.1
  - @memberjunction/ai-engine-base@5.4.1
  - @memberjunction/ai-core-plus@5.4.1
  - @memberjunction/actions-base@5.4.1
  - @memberjunction/ng-auth-services@5.4.1
  - @memberjunction/ng-artifacts@5.4.1
  - @memberjunction/ng-dashboard-viewer@5.4.1
  - @memberjunction/communication-types@5.4.1
  - @memberjunction/entity-communications-base@5.4.1
  - @memberjunction/graphql-dataprovider@5.4.1
  - @memberjunction/core@5.4.1
  - @memberjunction/core-entities@5.4.1

## 5.4.0

### Patch Changes

- c9a760c: no migration
- Updated dependencies [439129c]
- Updated dependencies [8a11457]
- Updated dependencies [c9a760c]
- Updated dependencies [081d657]
- Updated dependencies [6bcfa1c]
  - @memberjunction/ng-dashboards@5.4.0
  - @memberjunction/graphql-dataprovider@5.4.0
  - @memberjunction/ng-core-entity-forms@5.4.0
  - @memberjunction/core-entities@5.4.0
  - @memberjunction/ng-explorer-settings@5.4.0
  - @memberjunction/ng-explorer-core@5.4.0
  - @memberjunction/ng-shared@5.4.0
  - @memberjunction/ng-file-storage@5.4.0
  - @memberjunction/ai-engine-base@5.4.0
  - @memberjunction/ai-core-plus@5.4.0
  - @memberjunction/actions-base@5.4.0
  - @memberjunction/ng-artifacts@5.4.0
  - @memberjunction/ng-dashboard-viewer@5.4.0
  - @memberjunction/communication-types@5.4.0
  - @memberjunction/entity-communications-base@5.4.0
  - @memberjunction/ng-auth-services@5.4.0
  - @memberjunction/core@5.4.0

## 5.3.1

### Patch Changes

- @memberjunction/ai-engine-base@5.3.1
- @memberjunction/ai-core-plus@5.3.1
- @memberjunction/actions-base@5.3.1
- @memberjunction/ng-auth-services@5.3.1
- @memberjunction/ng-core-entity-forms@5.3.1
- @memberjunction/ng-dashboards@5.3.1
- @memberjunction/ng-explorer-core@5.3.1
- @memberjunction/ng-explorer-settings@5.3.1
- @memberjunction/ng-shared@5.3.1
- @memberjunction/ng-artifacts@5.3.1
- @memberjunction/ng-dashboard-viewer@5.3.1
- @memberjunction/ng-file-storage@5.3.1
- @memberjunction/communication-types@5.3.1
- @memberjunction/entity-communications-base@5.3.1
- @memberjunction/graphql-dataprovider@5.3.1
- @memberjunction/core@5.3.1
- @memberjunction/core-entities@5.3.1

## 5.3.0

### Patch Changes

- Updated dependencies [a6aea29]
- Updated dependencies [1692c53]
- Updated dependencies [7af1846]
  - @memberjunction/graphql-dataprovider@5.3.0
  - @memberjunction/ng-dashboards@5.3.0
  - @memberjunction/core-entities@5.3.0
  - @memberjunction/ng-artifacts@5.3.0
  - @memberjunction/ng-explorer-core@5.3.0
  - @memberjunction/ng-core-entity-forms@5.3.0
  - @memberjunction/ng-explorer-settings@5.3.0
  - @memberjunction/ng-shared@5.3.0
  - @memberjunction/ng-file-storage@5.3.0
  - @memberjunction/ng-dashboard-viewer@5.3.0
  - @memberjunction/ai-engine-base@5.3.0
  - @memberjunction/ai-core-plus@5.3.0
  - @memberjunction/actions-base@5.3.0
  - @memberjunction/communication-types@5.3.0
  - @memberjunction/entity-communications-base@5.3.0
  - @memberjunction/ng-auth-services@5.3.0
  - @memberjunction/core@5.3.0

## 5.2.0

### Patch Changes

- 5e5fab6: Standardize entity subclass naming with MJ-prefix rename map in CodeGen, update cross-package references to use new names, add share/edit/delete UI triggers to collections dashboard, add dbEncrypt CLI config, and fix stale entity name references in migration JSON config columns
- Updated dependencies [5e5fab6]
- Updated dependencies [06d889c]
- Updated dependencies [3542cb6]
- Updated dependencies [4618227]
  - @memberjunction/core-entities@5.2.0
  - @memberjunction/core@5.2.0
  - @memberjunction/graphql-dataprovider@5.2.0
  - @memberjunction/ai-engine-base@5.2.0
  - @memberjunction/ai-core-plus@5.2.0
  - @memberjunction/actions-base@5.2.0
  - @memberjunction/ng-core-entity-forms@5.2.0
  - @memberjunction/ng-dashboards@5.2.0
  - @memberjunction/ng-explorer-core@5.2.0
  - @memberjunction/ng-explorer-settings@5.2.0
  - @memberjunction/ng-shared@5.2.0
  - @memberjunction/ng-dashboard-viewer@5.2.0
  - @memberjunction/communication-types@5.2.0
  - @memberjunction/entity-communications-base@5.2.0
  - @memberjunction/ng-artifacts@5.2.0
  - @memberjunction/ng-file-storage@5.2.0
  - @memberjunction/ng-auth-services@5.2.0

## 5.1.0

### Patch Changes

- f426d43: Fix CodeGen to apply excludeSchemas filter consistently across all generators (TypeScript, Angular, GraphQL), not just SQL generation. Also adds cleanup for orphaned Angular entity form directories when entities are renamed or deleted.
  - @memberjunction/ai-engine-base@5.1.0
  - @memberjunction/ai-core-plus@5.1.0
  - @memberjunction/actions-base@5.1.0
  - @memberjunction/ng-auth-services@5.1.0
  - @memberjunction/ng-core-entity-forms@5.1.0
  - @memberjunction/ng-dashboards@5.1.0
  - @memberjunction/ng-explorer-core@5.1.0
  - @memberjunction/ng-explorer-settings@5.1.0
  - @memberjunction/ng-shared@5.1.0
  - @memberjunction/ng-artifacts@5.1.0
  - @memberjunction/ng-dashboard-viewer@5.1.0
  - @memberjunction/ng-file-storage@5.1.0
  - @memberjunction/communication-types@5.1.0
  - @memberjunction/entity-communications-base@5.1.0
  - @memberjunction/graphql-dataprovider@5.1.0
  - @memberjunction/core@5.1.0
  - @memberjunction/core-entities@5.1.0

## 5.0.0

### Major Changes

- 4aa1b54: breaking changes due to class name updates/approach

### Patch Changes

- 786a390: Remove explicit 3.0 references in several areas
- Updated dependencies [3cca644]
- Updated dependencies [786a390]
- Updated dependencies [737b56b]
- Updated dependencies [a3e7cb6]
- Updated dependencies [4aa1b54]
  - @memberjunction/ng-dashboards@5.0.0
  - @memberjunction/communication-types@5.0.0
  - @memberjunction/graphql-dataprovider@5.0.0
  - @memberjunction/core@5.0.0
  - @memberjunction/core-entities@5.0.0
  - @memberjunction/ai-engine-base@5.0.0
  - @memberjunction/ai-core-plus@5.0.0
  - @memberjunction/actions-base@5.0.0
  - @memberjunction/ng-auth-services@5.0.0
  - @memberjunction/ng-core-entity-forms@5.0.0
  - @memberjunction/ng-explorer-core@5.0.0
  - @memberjunction/ng-explorer-settings@5.0.0
  - @memberjunction/ng-shared@5.0.0
  - @memberjunction/ng-artifacts@5.0.0
  - @memberjunction/ng-dashboard-viewer@5.0.0
  - @memberjunction/ng-file-storage@5.0.0
  - @memberjunction/entity-communications-base@5.0.0

## 4.4.0

### Patch Changes

- Updated dependencies [61079e9]
- Updated dependencies [bef7f69]
  - @memberjunction/core@4.4.0
  - @memberjunction/ai-engine-base@4.4.0
  - @memberjunction/ai-core-plus@4.4.0
  - @memberjunction/actions-base@4.4.0
  - @memberjunction/ng-auth-services@4.4.0
  - @memberjunction/ng-core-entity-forms@4.4.0
  - @memberjunction/ng-dashboards@4.4.0
  - @memberjunction/ng-explorer-core@4.4.0
  - @memberjunction/ng-explorer-settings@4.4.0
  - @memberjunction/ng-shared@4.4.0
  - @memberjunction/ng-artifacts@4.4.0
  - @memberjunction/ng-dashboard-viewer@4.4.0
  - @memberjunction/ng-file-storage@4.4.0
  - @memberjunction/communication-types@4.4.0
  - @memberjunction/entity-communications-base@4.4.0
  - @memberjunction/graphql-dataprovider@4.4.0
  - @memberjunction/core-entities@4.4.0

## 4.3.1

### Patch Changes

- f1b4a98: Restore singleton packages as regular dependencies in Angular Bootstrap and Explorer packages, and fix false positive error detection in CLI migrate command.
- Updated dependencies [f1b4a98]
  - @memberjunction/ng-auth-services@4.3.1
  - @memberjunction/ng-explorer-core@4.3.1
  - @memberjunction/ng-core-entity-forms@4.3.1
  - @memberjunction/ng-explorer-settings@4.3.1
  - @memberjunction/ng-dashboards@4.3.1
  - @memberjunction/ai-engine-base@4.3.1
  - @memberjunction/ai-core-plus@4.3.1
  - @memberjunction/actions-base@4.3.1
  - @memberjunction/ng-shared@4.3.1
  - @memberjunction/ng-artifacts@4.3.1
  - @memberjunction/ng-dashboard-viewer@4.3.1
  - @memberjunction/ng-file-storage@4.3.1
  - @memberjunction/communication-types@4.3.1
  - @memberjunction/entity-communications-base@4.3.1
  - @memberjunction/graphql-dataprovider@4.3.1
  - @memberjunction/core@4.3.1
  - @memberjunction/core-entities@4.3.1

## 4.3.0

### Patch Changes

- Updated dependencies [564e1af]
  - @memberjunction/graphql-dataprovider@4.3.0
  - @memberjunction/core-entities@4.3.0
  - @memberjunction/ng-core-entity-forms@4.3.0
  - @memberjunction/ng-dashboards@4.3.0
  - @memberjunction/ng-explorer-core@4.3.0
  - @memberjunction/ng-explorer-settings@4.3.0
  - @memberjunction/ng-shared@4.3.0
  - @memberjunction/ng-file-storage@4.3.0
  - @memberjunction/ai-engine-base@4.3.0
  - @memberjunction/ai-core-plus@4.3.0
  - @memberjunction/actions-base@4.3.0
  - @memberjunction/ng-artifacts@4.3.0
  - @memberjunction/ng-dashboard-viewer@4.3.0
  - @memberjunction/communication-types@4.3.0
  - @memberjunction/entity-communications-base@4.3.0

## 4.2.0

### Patch Changes

- Updated dependencies [d2938db]
  - @memberjunction/ng-auth-services@4.2.0
  - @memberjunction/ng-explorer-core@4.2.0
  - @memberjunction/ai-engine-base@4.2.0
  - @memberjunction/ai-core-plus@4.2.0
  - @memberjunction/actions-base@4.2.0
  - @memberjunction/ng-core-entity-forms@4.2.0
  - @memberjunction/ng-dashboards@4.2.0
  - @memberjunction/ng-explorer-settings@4.2.0
  - @memberjunction/ng-shared@4.2.0
  - @memberjunction/ng-artifacts@4.2.0
  - @memberjunction/ng-dashboard-viewer@4.2.0
  - @memberjunction/ng-file-storage@4.2.0
  - @memberjunction/communication-types@4.2.0
  - @memberjunction/entity-communications-base@4.2.0
  - @memberjunction/graphql-dataprovider@4.2.0
  - @memberjunction/core@4.2.0
  - @memberjunction/core-entities@4.2.0

## 4.1.0

### Patch Changes

- Updated dependencies [77839a9]
- Updated dependencies [2ea241f]
- Updated dependencies [5af036f]
  - @memberjunction/core@4.1.0
  - @memberjunction/ng-core-entity-forms@4.1.0
  - @memberjunction/ng-dashboards@4.1.0
  - @memberjunction/ng-explorer-core@4.1.0
  - @memberjunction/ng-explorer-settings@4.1.0
  - @memberjunction/core-entities@4.1.0
  - @memberjunction/ai-engine-base@4.1.0
  - @memberjunction/ai-core-plus@4.1.0
  - @memberjunction/actions-base@4.1.0
  - @memberjunction/ng-auth-services@4.1.0
  - @memberjunction/ng-shared@4.1.0
  - @memberjunction/ng-artifacts@4.1.0
  - @memberjunction/ng-dashboard-viewer@4.1.0
  - @memberjunction/ng-file-storage@4.1.0
  - @memberjunction/communication-types@4.1.0
  - @memberjunction/entity-communications-base@4.1.0
  - @memberjunction/graphql-dataprovider@4.1.0

## 4.0.0

### Major Changes

- 8366d44: we goin' to 4.0!
- fe73344: Angular 21/Node 24/ESM everywhere, and more
- 7aa23e7: 4.0
- 5f6306c: 4.0

### Minor Changes

- e06f81c: changed SO much!

### Patch Changes

- Updated dependencies [2f86270]
- Updated dependencies [4723079]
- Updated dependencies [65b4274]
- Updated dependencies [8366d44]
- Updated dependencies [f159146]
- Updated dependencies [718b0ee]
- Updated dependencies [5c7f6ab]
- Updated dependencies [fe73344]
- Updated dependencies [0a0cda1]
- Updated dependencies [5f6306c]
- Updated dependencies [e06f81c]
  - @memberjunction/ng-dashboards@4.0.0
  - @memberjunction/ng-core-entity-forms@4.0.0
  - @memberjunction/graphql-dataprovider@4.0.0
  - @memberjunction/ai-engine-base@4.0.0
  - @memberjunction/ai-core-plus@4.0.0
  - @memberjunction/actions-base@4.0.0
  - @memberjunction/ng-auth-services@4.0.0
  - @memberjunction/ng-explorer-core@4.0.0
  - @memberjunction/ng-explorer-settings@4.0.0
  - @memberjunction/ng-shared@4.0.0
  - @memberjunction/ng-artifacts@4.0.0
  - @memberjunction/ng-dashboard-viewer@4.0.0
  - @memberjunction/ng-file-storage@4.0.0
  - @memberjunction/communication-types@4.0.0
  - @memberjunction/entity-communications-base@4.0.0
  - @memberjunction/core@4.0.0
  - @memberjunction/core-entities@4.0.0

## 3.4.0

### Patch Changes

- 3a71e4e: Fix large text field corruptions, cross-platform improvements, more robust environment variable parsing for boolean values
- Updated dependencies [a3961d5]
  - @memberjunction/core@3.4.0
  - @memberjunction/ng-shared@3.4.0
  - @memberjunction/graphql-dataprovider@3.4.0
  - @memberjunction/ng-auth-services@3.4.0

## 3.3.0

### Patch Changes

- @memberjunction/ng-shared@3.3.0
- @memberjunction/graphql-dataprovider@3.3.0
- @memberjunction/ng-auth-services@3.3.0
- @memberjunction/core@3.3.0

## 3.2.0

### Patch Changes

- 470bc9d: Fix npm deployment issue with Angular/Bootstrap package
- Updated dependencies [6806a6c]
  - @memberjunction/graphql-dataprovider@3.2.0
  - @memberjunction/ng-shared@3.2.0
  - @memberjunction/ng-auth-services@3.2.0
  - @memberjunction/core@3.2.0

## 3.1.1

### Patch Changes

- Updated dependencies [8c0b624]
  - @memberjunction/graphql-dataprovider@3.1.1
  - @memberjunction/ng-shared@3.1.1
  - @memberjunction/ng-auth-services@3.1.1
  - @memberjunction/core@3.1.1

## 3.0.0

### Patch Changes

- @memberjunction/ng-auth-services@3.0.0
- @memberjunction/ng-shared@3.0.0
- @memberjunction/graphql-dataprovider@3.0.0
- @memberjunction/core@3.0.0
