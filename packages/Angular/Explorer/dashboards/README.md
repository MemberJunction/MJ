# @memberjunction/ng-dashboards

Comprehensive Angular dashboard components for MemberJunction Explorer, providing administrative interfaces for AI operations, entity management, actions, communication, testing, scheduling, credentials, API keys, version history, MCP servers, and more.

## Overview

This package provides a rich collection of dashboard components registered as `BaseResourceComponent` subclasses. Each dashboard is loaded dynamically within the Explorer shell based on application navigation configuration. Dashboards resolve data with `RunView.FromMetadataProvider(...)` and `BaseEngine` singletons, persist user preferences via `UserInfoEngine.Instance` (`MJ: User Settings`), synchronize state cleanly to URL query parameters, expose `SetAgentContext` / `SetAgentClientTools` metadata, and follow semantic `--mj-*` CSS design tokens.

- **Appearance Studio & Admin Consolidation**: Brand theming (`ThemeStudioResource`, `ThemeManagerResource`) and sign-in page design (`LoginStudioResource`) sit together under `Appearance Studio`, while `AdminIdentityAccessComponent` exposes Permissions (`User Access`, `Resource Access`, `Audit Log`) and Credentials sections directly under `Admin → Identity & Access`. `RubricDriftResourceComponent` resides under `Rubrics/`, and compliance admin resides under `Communication/compliance/`.

```mermaid
graph TD
    BRC["BaseResourceComponent"] --> AID["AI Dashboard"]
    BRC --> EAD["Entity Admin Dashboard"]
    BRC --> ACT["Actions Dashboard"]
    BRC --> COM["Communication Dashboard"]
    BRC --> TST["Testing Dashboard"]
    BRC --> SCH["Scheduling Dashboard"]
    BRC --> CRD["Credentials Dashboard"]
    BRC --> AK["API Keys Dashboard"]
    BRC --> MCP["MCP Dashboard"]
    BRC --> CS["Component Studio"]
    BRC --> DE["Data Explorer"]
    BRC --> VH["Version History"]
    BRC --> QB["Query Browser"]
    BRC --> DB["Dashboard Browser"]
    BRC --> HD["Home Dashboard"]
    BRC --> LST["Lists Dashboard"]
    BRC --> KH["Knowledge Hub"]
    KH --> VS["Vector Search"]
    KH --> DD["Duplicate Detection"]
    KH --> CL["Clustering"]
    KH --> AT["Content Autotagging"]
    KH --> KC["Knowledge Config"]

    style BRC fill:#7c5295,stroke:#563a6b,color:#fff
    style KH fill:#2d8659,stroke:#1a5c3a,color:#fff
    style VS fill:#2d8659,stroke:#1a5c3a,color:#fff
    style DD fill:#2d8659,stroke:#1a5c3a,color:#fff
    style CL fill:#2d8659,stroke:#1a5c3a,color:#fff
    style AT fill:#2d8659,stroke:#1a5c3a,color:#fff
    style KC fill:#2d8659,stroke:#1a5c3a,color:#fff
    style AID fill:#2d6a9f,stroke:#1a4971,color:#fff
    style EAD fill:#2d6a9f,stroke:#1a4971,color:#fff
    style ACT fill:#2d6a9f,stroke:#1a4971,color:#fff
    style COM fill:#2d8659,stroke:#1a5c3a,color:#fff
    style TST fill:#2d8659,stroke:#1a5c3a,color:#fff
    style SCH fill:#2d8659,stroke:#1a5c3a,color:#fff
    style CRD fill:#b8762f,stroke:#8a5722,color:#fff
    style AK fill:#b8762f,stroke:#8a5722,color:#fff
    style MCP fill:#b8762f,stroke:#8a5722,color:#fff
    style CS fill:#b8762f,stroke:#8a5722,color:#fff
    style DE fill:#2d6a9f,stroke:#1a4971,color:#fff
    style VH fill:#2d8659,stroke:#1a5c3a,color:#fff
    style QB fill:#b8762f,stroke:#8a5722,color:#fff
    style DB fill:#b8762f,stroke:#8a5722,color:#fff
    style HD fill:#7c5295,stroke:#563a6b,color:#fff
    style LST fill:#2d6a9f,stroke:#1a4971,color:#fff
```

## Dashboards

### AI Dashboard
- **Execution Monitoring**: Real-time AI execution tracking with KPI cards, time-series charts, and performance heatmaps
- **Prompt Management**: Create, edit, and version AI prompts with model-prompt priority matrix
- **Agent Configuration**: Configure AI agents with filtering and inline editing
- **Model Management**: Manage AI model configurations
- **System Configuration**: System-wide AI settings management

### Actions Dashboard
- **Action Explorer**: Tree-based action browser with category management
- **Execution Monitoring**: Monitor action execution logs
- **Scheduled Actions**: Manage scheduled action configurations
- **Code Management**: View and manage action code
- **Entity Integration**: Configure entity-action relationships
- **Security Permissions**: Manage action-level permissions

### Data Explorer
- **Navigation Panel**: Tree-based entity browser
- **View Workspace & Pluggable View Types**: Delegates saved view management, `MJ: User View Categories` grouping, `<mj-view-sharing-panel>` resource permissions, Alternate Base View switching, and pluggable renderers (Grid, Cards, Timeline, Map, Calendar, Kanban, Chart, Pivot) to `<mj-view-workspace>`
- **Pin to Home & Add to Dashboard**: Pins saved views to Home (`PinUserViewToHome`) and inserts `'View'` parts onto accessible dashboards (`AddViewToDashboardDialogComponent` / `AddUserViewToDashboard`)
- **Filter Dialog**: Dynamic filter construction and AI Smart Filter previews

### Communication Dashboard
- Monitor, logs, providers, runs, and template management for entity communications
- **Compliance & Admin** (`CommunicationComplianceAdminResource`, `CommunicationsAdminDashboardComponent`): administration for [Communications](../../../../guides/COMMUNICATIONS_GUIDE.md), in six tabs:
  - **Gate Simulator**: run the compliance gate for a sender, recipient, preference and message class without sending
  - **Senders & Permissions**: `MJ: Communication Senders` and who may send as each
  - **Regimes & Jurisdictions**: enable or disable compliance regimes and review their rules and jurisdictions
  - **Endpoints & Suppressions**: look up an address, see its status and suppressions, block it, or revoke a suppression
  - **Policies & Principals**: suppression policies, and the entities registered as message recipients
  - **Sending Domains & DNS**: register a domain with its provider, show the DNS records to publish, verify, revoke
- Server-side actions use the `Communications.*` Remote Operations and require Owner privileges or the `Communications: Admin` authorization; the tabs read and edit the underlying entities under normal entity permissions.

### Testing Dashboard
- Test execution, analytics, review, and explorer views for MJ's testing framework

### Scheduling Dashboard
- Overview, jobs, and activity monitoring for scheduled tasks

### Component Studio
- Visual component builder with AI assistant, code editing, specs, and versioning

### Knowledge Hub Dashboards

The Knowledge Hub application provides a suite of dashboards for managing vector infrastructure, content processing, and AI-powered data exploration.

#### Vector Search Dashboard
- **Unified search**: Combines vector similarity (Pinecone) with full-text search using Reciprocal Rank Fusion (RRF)
- **Entity document selection**: Pick which entity document to search against
- **Result cards**: Display matched records with relevance scores and metadata

#### Duplicate Detection Dashboard (`DuplicateDetectionResource`, Knowledge Hub → Duplicates)
- **Run detection**: Pick an Active entity document and run detection over the whole entity. Creating the `MJ: Duplicate Runs` record starts detection on the server; progress arrives through the `PipelineProgress` GraphQL subscription, with a 15-second database poll as a fallback, and the page reconnects to a run still in progress.
- **Threshold and reasoning controls**: Potential/Absolute Match sliders and the LLM Reasoning switch and threshold. All of them **save onto the entity document**; they are not one-run overrides.
- **Kanban board**: One card per source record with all of its candidate matches, in **Pending Review**, **Approved** and **Rejected** columns. Approve, Reject or drag a card to set every match's `ApprovalStatus`. Filters for entity, score range and date range.
- **Comparison slide-in**: Side-by-side view of the source record and every candidate, with differences-only mode, dependency counts per record, a survivor choice, per-field value selection, and per-candidate **Skip**. When LLM reasoning ran: the AI verdict and confidence, a "disagrees with the vector score" flag, a **Why?** popover with the model's reasoning, and the model's proposed survivor and field values pre-filled.
- **Merge confirmation**: Dialog listing the survivor, field overrides, dependencies to transfer and records to delete, then `MergeRecords` through the component's provider. Read-only when the entity has `AllowRecordMerge = false`.
- **Agent context and tools**: `SelectEntityDocument`, `RunDuplicateDetection`, `FilterDuplicatesByEntity`, `SetDuplicateDisplayMode`, `RefreshDuplicateDetection`. Approving, rejecting and merging are deliberately not exposed to the agent.

See the [Duplicate Management Guide](../../../../guides/DUPLICATE_MANAGEMENT_GUIDE.md) for the full workflow, configuration and known limitations.

#### Clustering Dashboard
- **Scatter plot visualization**: Interactive SVG scatter plot powered by `@memberjunction/ng-clustering`
- **Detail panel**: Click a point to see entity metadata, cluster members, and navigate to the record
- **Cluster member list**: Browse all records in the selected point's cluster
- **LLM cluster naming**: Generate descriptive cluster labels using the "Cluster Naming" AI prompt
- **Entity document selector**: Choose which entity document (and embedding model) to use when the entity has multiple documents
- **Save/restore**: Save visualizations with viewport state and cluster labels for later review
- **Config panel**: Positioned at top-left with algorithm, metric, and entity selection controls
- **FetchEntityVectors**: Uses the `FetchEntityVectors` GraphQL query to retrieve vectors from Pinecone with entity metadata filtering

#### Content Autotagging / "Classify" Dashboard
The Classify sub-app (driver class `AutotaggingPipelineResource`) is a thin host shell that delegates each tab to a self-contained sub-page component. See **[the Classify architecture README](src/AI/components/autotagging/README.md)** for the full component map, data layer, and feature details.

Left-navigation tabs:
- **Pipeline**: Real-time pipeline monitor — stage counts, KPI cards, live feed, and run controls with GraphQL progress subscription
- **Sources**: CRUD for content sources, source-detail panel, schedule dialog, full classifier config (taxonomy mode, thresholds, budgets) inline, and a dry-run disposition preview
- **Content Types**: Content type definitions with default embedding model / vector index
- **Run History**: Historical process-run logs with per-source detail

Tag curation lives on the separate **Tags** surface (driver class `Tags`, `src/AI/components/tags/tags-resource.component.ts`), not in Classify:
- **Overview**: The unique tags across all content sources
- **Taxonomy**: Tag governance — tree, duplicates, orphans, treemap, audit, plus per-tag **Governance / Synonyms / Scope** editors
- **Suggestions**: Human-in-the-loop review queue for ambiguous classifications (create as new / merge / reject, with bulk approve / reject)
- **Health**: Summary cards for the last health run's signals (merge candidates, low usage, wide nodes); each opens Suggestions filtered to that reason

Architecture: the former 5,147-line monolith was decomposed into 6 tab components (`tabs/`) + 4 dialog components (`dialogs/`) + a shared pure layer (`shared/`: types, formatters, dry-run disposition logic). Cacheable metadata is read from existing engines (`KnowledgeHubMetadataEngine`, `TagEngineBase`, `AIEngineBase`); high-volume rows use `RunView` (never cached).

#### Knowledge Config Dashboard
- **Central configuration**: Manage entity documents, vector indexes, vector databases, and content infrastructure
- **Uses KnowledgeHubMetadataEngine**: Singleton cache for all Knowledge Hub metadata with auto-refresh

### Predictive Studio

The Predictive Studio app (`src/PredictiveStudio/`) is a multi-section, lazy-loaded surface for training, comparing, deploying, and monitoring ML models (see the [Predictive Studio Guide](../../../../guides/PREDICTIVE_STUDIO_GUIDE.md)). Its sections include Home, Algorithm Catalog, Pipeline Builder, Experiments, Model Registry, Compare Runs, and **Models in Production** (`PSProductionResourceComponent` — deployed models, what each writes, schedule, last run, and a generic prediction-distribution mini-viz, all driven by `MJ: ML Model Scoring Bindings` + `MJ: Process Runs`). The panels read live engine data via `PredictiveStudioEngine`; Promote/Validate/Archive and experiment Pause/Resume/Cancel are wired to Remote Operations behind a confirm modal, and Home's "Ask the agent" CTA opens a docked, seeded Model-Dev-Agent chat. See [`src/PredictiveStudio/`](src/PredictiveStudio/) and the guide's [Business-User Experience](../../../../guides/PREDICTIVE_STUDIO_GUIDE.md#16-the-business-user-experience) section.

### Chief of Staff

The **Chief of Staff** application (`metadata/applications/.chief-of-staff-application.json`) is the control surface for a user's personal Chief of Staff agent. Each page is its own nav item and its own `BaseResourceComponent` in `src/ChiefOfStaff/`, all extending `BaseChiefOfStaffPage` ([`chief-of-staff-page-base.ts`](src/ChiefOfStaff/chief-of-staff-page-base.ts)), which holds the shared data load, request and routine actions, briefing reader, live reload and agent context. The pages use core entities only.

| Nav item | Driver class | What it shows |
|---|---|---|
| **Overview** (default) | `ChiefOfStaffOverview` (also registered as `ChiefOfStaffDashboard` and `ChiefOfStaffResource`, so tabs saved before the split still open) | KPI cards (active wakes, pending approvals, governance posture), the top pending approvals with inline Approve / Reject, and the next wake routines. Cards and "Manage" buttons open the other pages through their nav items (`OpenPage`). |
| **Approvals & Wakes** | `ChiefOfStaffApprovals` | The pending `MJ: AI Agent Requests` queue with Approve / Reject / Details (`<mj-agent-request-dialog>`), "Recent Resolved Decisions", and the user's AgentWake `MJ: User Routines` with Wake Now / Pause-Resume / Read Briefing / open-record actions. A `<mj-page-search>` filters both lists; `search` round-trips through the query params. |
| **Governance** | `ChiefOfStaffGovernance` | The user's `MJ: AI Agent User Policies` row for the Chief of Staff agent as an editable draft: coordination mode, status, data-access mode, the four channel modes, inter-agent coordination, the approval guardrails, the auto-approve threshold, and display-name and standing-instructions overrides, with Save / Reset. |

Data (one `RunViews` batch in `LoadChiefOfStaffData`; every filter comes from `BuildChiefOfStaffScopeFilters` and is bound to the signed-in user — with no current user a page loads nothing and shows an error banner):
- `MJ: AI Agent User Policies` filtered to the Chief of Staff agent (resolved by name, `CHIEF_OF_STAFF_AGENT_NAME`) and the current user
- `MJ: User Routines` for the current user where `RoutineType = 'AgentWake'` or the target is the Chief of Staff agent
- `MJ: AI Agent Requests` for the Chief of Staff agent **and** `RequestForUserID = current user`, excluding `Information` requests (max 100); each queue row shows its `RequestType` as a badge

Wake routines are listed in display order (`SortRoutinesForDisplay`: next wake first, unscheduled, then spent one-shots most recent first); a spent one-shot (`IsSpentOneShotRoutine`, Disabled after running with no next time) shows as `Fired` (`RoutineDisplayStatus`) and is hidden behind a "Show fired" toggle. "Wake Now" runs the `Run User Routine Now` action, which executes the routine without touching `NextRunAt`, so a one-shot keeps its scheduled time. An approval request that carries an outbound email (the email action stores To/CC/Subject/Body as JSON in `Comments`) gets a "View draft" toggle on its card: `ParseEmailApprovalPayload` reads the draft, the card shows headers and body inline, and "Copy" puts `FormatEmailDraftForClipboard` output (headers, blank line, body) on the clipboard for a mail client.

Mutations (all `BaseEntity.Save()` with `LatestResult.CompleteMessage` surfaced in a banner): `QuickRespondToRequest` (sets `Status` to Approved/Rejected, `RespondedAt`, `ResponseSource = 'Dashboard'`, `ResponseByUserID`), `TriggerWakeNow` (runs the `Run User Routine Now` action), `ToggleRoutineStatus` (Active ↔ Paused) and `SaveGovernancePolicy` (creates the policy row if none exists).

Live reload: a save or remote invalidation of any entity in `CHIEF_OF_STAFF_LIVE_ENTITIES` (`IsChiefOfStaffEntityChange`) reloads an attached page once per burst; a detached page reloads when it is shown again.

**Adding pages from another app.** An Open App adds its own pages to the Chief of Staff application with `MJ: Application Settings` rows, not by extending these components. Each row is scoped to the Chief of Staff application (`ApplicationID`), named `NavItem.<unique key>` (for example `NavItem.bizapps-tasks.priorities`), and holds one nav item as JSON in `Value`:

```json
{ "Label": "Priorities", "Icon": "fa-solid fa-bullseye", "ResourceType": "Custom", "DriverClass": "BizAppsTasksPriorities", "Sequence": 15 }
```

`BaseApplication.GetNavItems()` (`@memberjunction/ng-base-application`, `MergeNavItemExtensions`) adds these to every application's nav bar, so the mechanism is generic. The core pages sit at 10, 20 and 30, so `Sequence: 15` lands between Overview and Approvals & Wakes; an item without a `Sequence` goes last. An extension never becomes the default item, and one whose `Label` is already present is skipped. The `DriverClass` is a `BaseResourceComponent` registered by the app's client package; the page loads its own data, publishes its own agent context and reloads itself. The app's teardown deletes its rows. An extension cannot add cards to the Overview page.

The application is opt-in (`DefaultForNewUser: false`) and is not registered in the AI application. Its `DriverClass` values must be unique across all applications (integration check `app-wiring.AW4`); the Agent Requests and Routines screens already belong to the AI and Routines applications, and the Approvals & Wakes page links to those records directly.

Not yet implemented from the Phase 2 plan: `QuietHoursStart` / `QuietHoursEnd` and `MaxAutonomousActionsPerRun` do not exist on `MJ: AI Agent User Policies` and are not shown.

Agent context and client tools (open page / search / refresh only — no mutations) are built by the pure helpers in [`src/ChiefOfStaff/chief-of-staff-agent-context.ts`](src/ChiefOfStaff/chief-of-staff-agent-context.ts); see the package `CLAUDE.md` registry row for the boundary.

### Additional Dashboards
- **API Keys**: API key management with scopes, applications, and usage tracking
- **Credentials**: Credential management with categories, types, and audit
- **MCP (Model Context Protocol)**: MCP server management and testing
- **Version History**: Labels, diffs, restore, and graph visualization
- **Query Browser / Dashboard Browser**: Browse and manage queries and dashboards
- **Lists**: List management with categories, operations, and Venn diagrams
- **Home**: Default landing dashboard (`HomeDashboardComponent`) supporting both the classic overview and the unified **Layered Card Grid** experience via `@memberjunction/ng-dashboard-viewer` (`src/Home/home-layered-layout.ts`), Gate G11 validation with compiled Angular default parts (`HomePinnedShortcutsWidgetComponent`, `HomeQuickAccessWidgetComponent`) plus the opt-in `HomeNotificationsSummaryWidgetComponent` in the Unified Part Gallery (`All`, `Data & Views`, App pills, `Custom`), unified Part Configuration (`<mj-dashboard-part-dialog>`) & Properties/Event Wires (`<mj-dashboard-properties-dialog>`), and `MJ: Dashboard User States` persistence with named versions & auto-snapshots. See [`src/Home/README.md`](src/Home/README.md).

## Installation

```bash
npm install @memberjunction/ng-dashboards
```

## Key Dependencies

| Dependency | Purpose |
|---|---|
| `@memberjunction/core`, `@memberjunction/core-entities` | Entity metadata and data access |
| `@memberjunction/ng-base-application` | BaseResourceComponent base |
| `@memberjunction/ng-shared`, `@memberjunction/ng-shared-generic` | Shared services, loading indicators |
| `@memberjunction/ng-dashboard-viewer` | Dashboard rendering |
| `@memberjunction/ng-query-viewer` | Query execution and display |
| `@memberjunction/ng-ui-components` | MJ UI components |
| `@memberjunction/ui-primitives-core` | Standalone `@memberjunction/ui-primitives-core/angular` UI primitives (`<mj-surface>`, `<mj-card>`, `<mj-stat-tile>`, `<mj-badge>`, `<mj-row>`, `<mj-icon>`) |
| `d3` | Data visualization |
| `codemirror` | Code editing |

## Usage

```typescript
import { DashboardsModule } from '@memberjunction/ng-dashboards';

@NgModule({
  imports: [DashboardsModule]
})
export class AppModule {}
```

All dashboard components are registered via `@RegisterClass(BaseResourceComponent, 'ClassName')` and are loaded dynamically based on application navigation configuration. They do not need to be referenced directly in templates.

## Form Builder cockpit

`FormBuilderResourceComponent` (under `src/FormBuilder/`) is the
standalone Form Studio surface — reachable from the app rail. Cockpit
layout:

- **Left rail:** existing forms + version rail for the active form
  (Active / Pending / Inactive flags via `joinVersionsWithOverrides`).
  Row-level "Activate" / "Restore" buttons disambiguated by status.
- **Center pane (tabbed):** Preview / Code / Layout
  - **Preview:** live `<mj-interactive-form>` mount bound to a real
    Top-1 record from the target entity (ORDER BY name field). Spec
    merges live `EditableCode` over the saved spec so
    `dataRequirements` / charts continue to work.
  - **Code:** Monaco-style textarea editing of JSX.
  - **Layout:** legacy drag-drop canvas. Shows a divergence banner when
    the JSX has hand-authored content the canvas can't round-trip.
- **Right rail (chat pane):** "Refine with AI" — fires
  `ConversationBridgeService.RequestExpandOverlay()` and re-registers
  ActiveForm context.

**New-form flow** seeds the canvas + code from
`buildDefaultFormScaffold(entityName, provider)` (in
`@memberjunction/interactive-component-types/forms`). Manual create
starts at the same baseline as the AI agent path.

**EntityFormOverrideService** (under `ComponentStudio/services/`) holds
`activateVersion()` and `revertToComponent()` — client-side mirrors of
the server actions used by the cockpit's version-rail rows.

See [/plans/interactive-forms/phase-2-runtime-loop.md](../../../../plans/interactive-forms/phase-2-runtime-loop.md) for the full architecture.

## Unified Dashboard Editor, Core Home Card Grid & Part Gallery

`DashboardEditorComponent` (`src/DashboardEditor/`) and `HomeDashboardComponent` (`src/Home/`) share MemberJunction's **1-Platform / 2-Canvas** dashboard experience across both **Card Grid** (Bento/Home/executive) and **Golden Layout** (tabbed/split power-user) canvases:

- **One Unified Part Gallery (`src/shared/part-gallery-helpers.ts`)**: Clicking **`+ Add part`** on **either** Card Grid or Golden Layout opens the same App-categorized Part Gallery modal powered by `MJ: Components` (`DiscoverPluggableWidgets`) plus built-in Data & Views parts. Dynamic pills order cleanly as **`All` · `Data & Views` (`Entity View`, `Saved Query`, `AI Artifact`, `Web Page`) · App pills (`Home`, `Orders`, `Accounting`, ...) · `Custom`**, with the `Compiled | Runtime` type filter collapsed behind the `fa-sliders` Advanced toggle.
  - Picking a **`Data & Views`** item smoothly routes into `<mj-dashboard-part-dialog Mode="add" [InitialPartTypeName]>` pre-selected to that part type, then adds the configured part to whichever canvas is active.
  - Picking an **App / Custom** part adds it directly to the active canvas (automatically opening `<mj-dashboard-part-dialog>` if the part declares required properties without defaults).
- **One Unified Part Configuration & Properties/Event Wires**: Both Card Grid (via the card customize bar's `fa-sliders` button and the Customize header/floating bar `Properties` button) and Golden Layout open the exact same `<mj-dashboard-part-dialog>` (with `PartInputsEditor`) and `<mj-dashboard-properties-dialog>`, updating live without page reload.
- **3-Tier Layering & `MJ: Dashboard User States` Persistence (`dashboard-user-state-storage.ts`, `dashboard-layer-state.ts`)**: Card Grid dashboards resolve **Org Default → Highest-Priority Role → Personal Overlay** (`MJ: Dashboard User States`, never `localStorage`), storing per-user layout overrides, personal part config overrides, personal properties/wires, named versions, automatic pre-reset snapshots, and last-render thumbnails.
- **Core Home Card Grid & Compiled Home Parts (`src/Home/`)**: Composes `@memberjunction/ui-primitives-core/angular` primitives (`<mj-surface>`, `<mj-card>`, `<mj-stat-tile>`, `<mj-badge>`, `<mj-row>`, `<mj-icon>`) with default parts `HomePinnedShortcutsWidgetComponent` and `HomeQuickAccessWidgetComponent`, plus the opt-in `HomeNotificationsSummaryWidgetComponent` available via the Part Gallery (all registered in `MJ: Components` under `metadata/applications/.home-application.json`). See [Home README](src/Home/README.md).

## Core Ops Primitives Adoption & Pluggable Widgets

The seven Core Ops feature areas in `@memberjunction/ng-dashboards` compose standalone `@memberjunction/ui-primitives-core/angular` primitives (`<mj-surface>`, `<mj-card>`, `<mj-stat-tile>`, `<mj-badge>`, `<mj-row>`, `<mj-icon>`) with semantic `--mj-*` design tokens and publish three standalone compiled `BaseDashboardPart` widgets without modifying `public-api.ts` (re-exported via their respective feature modules):

| Feature Area | Primitives Adopted | Compiled `BaseDashboardPart` Widget | Supported Surfaces |
|---|---|---|---|
| **Actions** ([README](src/Actions/README.md)) | `<mj-surface>`, `<mj-stat-tile>`, `<mj-card>`, `<mj-row>`, `<mj-badge>` | `ActionsSummaryWidgetComponent` (`ACTIONS_SUMMARY_WIDGET_CLASS = 'ActionsSummaryWidget'`) | `home`, `dashboard`, `desktop-widget` |
| **Data Explorer** ([README](src/DataExplorer/README.md)) | `<mj-surface>`, `<mj-card>`, `<mj-row>`, `<mj-badge>` | `DataExplorerEntitiesWidgetComponent` (`DATA_EXPLORER_ENTITIES_WIDGET_CLASS = 'DataExplorerEntitiesWidget'`) | `home`, `dashboard` |
| **Scheduling** ([README](src/Scheduling/README.md)) | `<mj-surface>`, `<mj-stat-tile>`, `<mj-card>`, `<mj-row>`, `<mj-badge>` | `SchedulingHealthWidgetComponent` (`SCHEDULING_HEALTH_WIDGET_CLASS = 'SchedulingHealthWidget'`) | `home`, `dashboard`, `tray` |
| **Work Queue** ([README](src/WorkQueue/README.md)) | `<mj-surface>`, `<mj-stat-tile>`, `<mj-card>`, `<mj-badge>` | — | Explorer app |
| **Testing** ([README](src/Testing/README.md)) | `<mj-surface>`, `<mj-stat-tile>`, `<mj-card>`, `<mj-badge>` | — | Explorer app |
| **API Keys** ([README](src/APIKeys/README.md)) | `<mj-surface>`, `<mj-stat-tile>`, `<mj-badge>` | — | Explorer app |
| **Credentials** ([README](src/Credentials/README.md)) | `<mj-surface>`, `<mj-stat-tile>`, `<mj-badge>` | — | Explorer app |

Every widget exposes `static readonly WidgetDiscoveryMetadata` via `BuildWidgetDiscoveryFromCompiledClass(...)`, queries projected records with `RunView.FromMetadataProvider(...)` (`ResultType: 'simple'`), and includes tree-shake retention helpers (`LoadActionsSummaryWidget`, `LoadDataExplorerEntitiesWidget`, `LoadSchedulingHealthWidget`) exported by their feature modules.

## AI, Admin, Diagnostics, Component Studio & Knowledge Hub Primitives (Wave S5 Slice 3)

- **`AIAgentActivityWidgetComponent`** (`src/AI/components/widgets/`): standalone `BaseDashboardPart` (`SupportedSurfaces: ['home', 'dashboard', 'companion']`) exported and retained via `src/ai-dashboards.module.ts`, composing `<mj-surface>`, `<mj-stat-tile>`, `<mj-card>`, `<mj-metric>`, `<mj-badge>`, `<mj-row>`, and `<mj-icon>`.
- **`SystemHealthWidgetComponent`** (`src/SystemDiagnostics/`): standalone `BaseDashboardPart` (`SupportedSurfaces: ['home', 'dashboard', 'tray']`) exported and retained via `src/core-dashboards.module.ts`, combining `BaseEngineRegistry`, `LocalCacheManager`, `TelemetryManager`, and `MJ: Error Logs` signals.
- **Upgraded Dashboards**: `AI/` (Overview Hub, Analytics cards/KPIs, Models, Prompts, Agents), `Admin/` (`admin-container.component.html`), `SystemDiagnostics/`, `HealthObservatory/`, `ComponentStudio/` (`component-studio-dashboard`, `component-browser`), and `KnowledgeHub/` (`analytics`, `config`, `feature-pipelines`) compose `@memberjunction/ui-primitives-core/angular` elements with semantic `--mj-*` tokens. See [`src/AI/README.md`](src/AI/README.md) and [`src/SystemDiagnostics/README.md`](src/SystemDiagnostics/README.md).

## Build

```bash
cd packages/Angular/Explorer/dashboards && npm run build
```

## License

Business Source License 1.1 — see [LICENSE](../../../../LICENSE) for details.

## Related Guides

- [Dashboard Best Practices](../../../../guides/DASHBOARD_BEST_PRACTICES.md)
- [Home App & Dashboards Guide](../../../../guides/HOME_APP_AND_DASHBOARDS_GUIDE.md)
- [Agent-Aware UI Guide](../../../../guides/AGENT_AWARE_UI_GUIDE.md)
