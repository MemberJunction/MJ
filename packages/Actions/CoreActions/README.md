# `@memberjunction/core-actions`

The `@memberjunction/core-actions` package provides MemberJunction's core library of **200+ registered server-side actions and platform drivers** organized across **25 domain branches**. Every action extends `BaseAction` and registers via `@RegisterClass(BaseAction, ...)` so AI agents, workflow engines, scheduled jobs, and external API consumers can discover and execute it at runtime.

For the "thin wrapper" design philosophy and when to create an Action vs. importing a service class directly, see the [parent Actions CLAUDE.md](../CLAUDE.md).

> **Server-side only** — this package depends on Node.js APIs, database providers, and server-side MJ infrastructure. Never import it from Angular or other browser code.

---

## Table of Contents — Domain Branches

Every directory under `src/custom/` has its own `README.md` with full parameter tables, credential requirements, result codes, and usage examples:

| Branch | Actions / Drivers | Summary | Deep-Dive Leaf Docs |
|---|---|---|---|
| **[`ai/`](./src/custom/ai/README.md)** | 50+ registrations + `ActionSmithAgent` | Prompt/agent execution, hybrid skill/agent/action discovery, ActionSmith runtime actions, field suggestions, agent channels, image/video generation, Chief of Staff governance, mailbox/calendar & 3LO OAuth | [Chief of Staff & 3LO OAuth](./src/custom/ai/docs/chief-of-staff-and-oauth.md), [Discovery, Execution & Media](./src/custom/ai/docs/discovery-and-execution.md) |
| **[`artifacts/`](./src/custom/artifacts/README.md)** | 4 actions | Governed collaborative `MJ: Artifacts` (Docs, Slides, Spreadsheets) with ACLs, live Yjs hydration, and agent presence | — |
| **[`code-execution/`](./src/custom/code-execution/README.md)** | 1 action | Sandboxed code execution (`__ExecuteCode`) via shared `ExecuteCodeServiceProvider` | — |
| **[`communication/`](./src/custom/communication/README.md)** | 6 actions | MJ Communication Framework (`__SendSingleMessage`, `Send To Audience`), Slack/Teams webhooks, and owner-scoped connected chat reads | [Connected Chat (Teams/Slack/Google Chat)](./src/custom/communication/docs/connected-chat.md), [Webhooks & Messaging](./src/custom/communication/docs/webhooks-and-messaging.md) |
| **[`crud/`](./src/custom/crud/README.md)** | 6 actions | Metadata-driven entity CRUD (`Create`/`Get`/`GetRecords`/`Update`/`Delete`/`WriteEntityFields`) with runtime agent policy guards | [Policy Guard & Mutations](./src/custom/crud/docs/policy-guard-and-mutations.md) |
| **[`data/`](./src/custom/data/README.md)** | 25 actions | Canon semantic graph & governance, schema exploration, stored & ad-hoc SQL queries, bulk record processes, CSV/XML/JSON/aggregation/template transforms | [Canon & Semantic Graph](./src/custom/data/docs/canon-and-semantic-graph.md), [Querying & Data Transforms](./src/custom/data/docs/querying-and-transforms.md) |
| **[`demo/`](./src/custom/demo/README.md)** | 6 actions | Reference/utility actions (safe math, color converter, weather, stock price, text analyzer, unit converter) | — |
| **[`esignature/`](./src/custom/esignature/README.md)** | 4 actions | Thin wrappers over `SignatureEngine` (send envelope, poll status, download signed PDF, void) | — |
| **[`files/`](./src/custom/files/README.md)** | 23 actions | Multi-cloud storage (`Azure`, `S3`, `GCS`, `Google Drive`, `Dropbox`, `Box`, `SharePoint`), multi-turn `.pdf`/`.docx`/`.xlsx` builder, PDF/Excel extraction, ZIP compression | [Cloud File Storage](./src/custom/files/docs/cloud-storage.md), [Document Authoring & Parsing](./src/custom/files/docs/document-authoring-and-parsing.md) |
| **[`geo/`](./src/custom/geo/README.md)** | 1 action | Keyset-paginated `Scheduled Geocoding` maintenance job for geo-enabled entities | — |
| **[`github/`](./src/custom/github/README.md)** | 14 actions | Compound GitHub engineering actions: repo context, code search, atomic multi-file Git Data API commits, PR review/merge, issues, CI logs | [Auth & Guardrails](./src/custom/github/docs/auth-and-guardrails.md), [GitHub Skill](./src/custom/github/SKILL.md) |
| **[`integration/`](./src/custom/integration/README.md)** | 7 actions | SSRF-guarded HTTP/GraphQL, OAuth 2.0 flow, API rate limiter, Gamma presentations, dynamic integration action generator & executor | [HTTP, GraphQL, OAuth & Rate Limiter](./src/custom/integration/docs/http-graphql-oauth-ratelimit.md), [Gamma Demo](./gamma-action-demo.md) |
| **[`interactive-forms/`](./src/custom/interactive-forms/README.md)** | 12 actions | Runtime entity form overrides (`ComponentSpec` + `EntityFormOverride`) and slot-based form contributions | — |
| **[`lists/`](./src/custom/lists/README.md)** | 18 actions | List CRUD, view/query materialization, set composition, drop-guarded sync, audience resolution, sharing & invitations | — |
| **[`mcp/`](./src/custom/mcp/README.md)** | 5 actions | External Model Context Protocol (MCP) connection testing, tool discovery/sync, and tool execution | — |
| **[`meetings/`](./src/custom/meetings/README.md)** | 2 actions + 5 drivers | Standalone meeting creation & multi-platform transcript ingestion with dual-mode OAuth/org credentials, occurrence pinning, and private-by-default persistence | [Zoom](./src/custom/meetings/docs/zoom.md), [Microsoft Teams](./src/custom/meetings/docs/microsoft-teams.md), [Google Meet](./src/custom/meetings/docs/google-meet.md), [Attached Files & Persistence](./src/custom/meetings/docs/attached-files-and-persistence.md) |
| **[`record-cloning/`](./src/custom/record-cloning/README.md)** | 2 actions | Deep single-record and batch record cloning with `DryRun` preview | — |
| **[`search/`](./src/custom/search/README.md)** | 2 actions | Unified internal cross-source search (`__Internal_Search`) and scope-constrained search (`__Scoped_Search`) | — |
| **[`security/`](./src/custom/security/README.md)** | 1 action | Password strength evaluation (`zxcvbn`) and policy-compliant random password generation | — |
| **[`user-management/`](./src/custom/user-management/README.md)** | 5 actions | Domain-validated user/employee creation, role assignment, permission checks, email uniqueness | — |
| **[`utilities/`](./src/custom/utilities/README.md)** | 12 actions + shared services | Google address/geocoding, IP/Census lookup, business days, QR codes, vectorization/re-embedding, external change detection, artifact snapshot refresh, binary renderers | [Address & Geo Services](./src/custom/utilities/docs/address-and-geo-services.md), [Document Renderers & Vectors](./src/custom/utilities/docs/document-renderers-and-vectors.md) |
| **[`views/`](./src/custom/views/README.md)** | 3 actions | Typed `MJ: User Views` lifecycle (`Create User View`, `Update User View`, `List User Views`) with FLS/RLS, dry-run validation, read-only policy ceiling safety, and Data Explorer deep links | — |
| **[`visualization/`](./src/custom/visualization/README.md)** | 9 actions | D3 SVG charts/diagrams/word clouds/networks/infographics, Rough.js sketches, headless-Chromium Mermaid, MJ Interactive Architecture Diagrams | [SVG & Theming](./src/custom/visualization/docs/svg-and-theming.md), [Mermaid & Architecture Diagrams](./src/custom/visualization/docs/mermaid-and-architecture.md), [SVG Interactivity](./SVG-INTERACTIVITY.md) |
| **[`web/`](./src/custom/web/README.md)** | 9 actions + worker pool | Multi-provider web search (Brave, Perplexity, Tavily, Google Custom Search, DuckDuckGo), worker-isolated page/PDF/DOCX extraction, RSS feeds, URL validation & metadata | [Search Providers](./src/custom/web/docs/search-providers.md), [Content Extraction & Workers](./src/custom/web/docs/content-extraction-and-workers.md), [Google Search Testing](./GOOGLE_SEARCH_TESTING.md) |
| **[`workflow/`](./src/custom/workflow/README.md)** | 5 actions | Control-flow primitives: `Conditional`, `Loop`, `Parallel Execute`, `Retry`, `Delay` | — |

### Quick Links to High-Interest Connectors

- **Meetings & Transcripts:** [Zoom (Meetings & Cloud Transcripts)](./src/custom/meetings/docs/zoom.md) · [Microsoft Teams (Graph API)](./src/custom/meetings/docs/microsoft-teams.md) · [Google Meet (Meet API v2 & DWD)](./src/custom/meetings/docs/google-meet.md) · [Attached Files & Persistence](./src/custom/meetings/docs/attached-files-and-persistence.md)
- **Workplace Chat, Mail & Calendar:** [Connected Chat (Teams / Slack / Google Chat)](./src/custom/communication/docs/connected-chat.md) · [Chief of Staff Mail, Calendar & 3LO OAuth](./src/custom/ai/docs/chief-of-staff-and-oauth.md)
- **Developer & Data Connectors:** [GitHub Auth & Guardrails](./src/custom/github/docs/auth-and-guardrails.md) · [Cloud File Storage](./src/custom/files/docs/cloud-storage.md) · [Canon & Semantic Graph](./src/custom/data/docs/canon-and-semantic-graph.md) · [Web Search Providers](./src/custom/web/docs/search-providers.md)

---

## Installation

```bash
pnpm add @memberjunction/core-actions
```

Inside the MemberJunction monorepo, add `"@memberjunction/core-actions"` to your package's `package.json` and run `pnpm install` at the repository root.

---

## Architecture

The package is structured into hand-written **custom actions & drivers** under `src/custom/` (25 domain directories), **CodeGen-maintained generated actions** in `src/generated/action_subclasses.ts`, and centralized API key loading in `src/config.ts`.

```mermaid
graph TD
    subgraph CoreActions["@memberjunction/core-actions"]
        direction TB
        IDX["src/index.ts\n(exports all actions & drivers)"]

        subgraph Custom["src/custom/ -- 25 domain branches"]
            direction LR
            G1["ai/ · artifacts/ · interactive-forms/"]
            G2["meetings/ · communication/ · esignature/"]
            G3["crud/ · data/ · lists/ · record-cloning/ · search/ · views/"]
            G4["files/ · github/ · integration/ · mcp/ · web/"]
            G5["visualization/ · utilities/ · geo/ · workflow/"]
            G6["code-execution/ · security/ · user-management/ · demo/"]
        end

        GEN["src/generated/\naction_subclasses.ts"]
        CFG["src/config.ts\n(API key loading)"]
    end

    subgraph Deps["Framework Packages"]
        BASE["@memberjunction/actions-base"]
        ENG["@memberjunction/actions"]
        CORE["@memberjunction/core"]
        GLOBAL["@memberjunction/global"]
    end

    IDX --> Custom
    IDX --> GEN
    Custom --> ENG
    Custom --> BASE
    GEN --> ENG
    GEN --> BASE
    ENG --> BASE
    BASE --> CORE
    BASE --> GLOBAL

    style CoreActions fill:#2d6a9f,stroke:#1a4971,color:#fff
    style Custom fill:#2d8659,stroke:#1a5c3a,color:#fff
    style Deps fill:#64748b,stroke:#475569,color:#fff
    style GEN fill:#7c5295,stroke:#563a6b,color:#fff
    style CFG fill:#b8762f,stroke:#8a5722,color:#fff
```

### Shared Base Classes

| Base Class | Location | Purpose |
|---|---|---|
| `BaseRecordMutationAction` | [`crud/base-record-mutation.action.ts`](./src/custom/crud/docs/policy-guard-and-mutations.md) | Shared parameter extraction, entity loading, `CompositeKey` handling, and error analysis for Create/Get/Update/Delete |
| `BaseFileStorageAction` | [`files/base-file-storage.action.ts`](./src/custom/files/docs/cloud-storage.md) | Caller-scoped storage account gate and provider resolution for all `File Storage: *` actions |
| `BaseFileHandlerAction` | [`utilities/base-file-handler.ts`](./src/custom/utilities/docs/document-renderers-and-vectors.md) | Permission-gated multi-source file loading (`FileID` in MJ Storage, URL, or direct data) |
| `BaseUserScopedCommunicationAction` | [`ai/user-scoped-communication.action.ts`](./src/custom/ai/docs/chief-of-staff-and-oauth.md) | Mailbox security gate and provider resolution pinning all `* My *` email/calendar operations to `ContextUser` |
| `BaseFindSkillsAction` / `BaseFindAgentsAction` / `BaseFindActionsAction` | [`ai/`](./src/custom/ai/docs/discovery-and-execution.md) | Shared hybrid vector + lexical discovery with permission filtering |
| `BaseGovernedArtifactAction` | [`artifacts/`](./src/custom/artifacts/README.md) | Shared parameter extraction & attribution for governed collaborative artifacts |
| `BaseSignatureAction` | [`esignature/`](./src/custom/esignature/README.md) | Shared `SignatureEngine` setup for eSignature actions |
| `GitHubBaseAction` | [`github/`](./src/custom/github/docs/auth-and-guardrails.md) | Shared `GitHubCredentialResolver`, repository allowlists, protected-branch guardrails, and resilient REST client |
| `BaseMeetingProvider` / `BaseTranscriptSource` | [`meetings/`](./src/custom/meetings/README.md) | Dual-mode per-user/org credentials, occurrence pinning, mandatory org-cred participant authorization, retries, and idempotent transcript persistence |
| `BaseUserViewAction` | [`views/`](./src/custom/views/README.md) | Shared `ContextUser` & `Provider` threading, `MJ: User Views` ownership/RLS checks, FLS collection, read-only policy ceiling, dry-run `RunView`, and Data Explorer navigation outputs |

### Generated Actions (`src/generated/action_subclasses.ts`)

CodeGen produces entity-specific child actions from natural-language `UserPrompt` definitions in the database using a **composition pattern** (extending `BaseAction` and invoking parent actions via `ActionEngineServer.Instance.RunAction()` at runtime — never hand-edited):

| Registration Name | Class | Parent Composition |
|---|---|---|
| `Create Conversation Record` | `Create_Conversation_Record_Action` | Child of `Create Record` |
| `Get AI Model Cost` | `Get_AI_Model_Cost_Action` | Child of `Get Record` |

---

## Configuration (`src/config.ts`)

External API keys for web search, Gamma presentations, and Google geocoding/address validation are loaded from `mj.config.cjs` with automatic environment-variable fallbacks (works even when no `mj.config.cjs` is present):

```javascript
// mj.config.cjs
module.exports = {
  braveApiKey: 'BSA...',               // or BRAVE_SEARCH_API_KEY (recommended for web search)
  perplexityApiKey: 'pplx-...',        // or PERPLEXITY_API_KEY
  tavilyApiKey: 'tvly-...',            // or TAVILY_API_KEY
  gammaApiKey: 'sk-gamma-...',         // or GAMMA_API_KEY
  google: {
    customSearch: {
      apiKey: 'AIza...',               // or GOOGLE_CUSTOM_SEARCH_API_KEY (legacy, retiring 2027-01-01)
      cx: '017...',                    // or GOOGLE_CUSTOM_SEARCH_CX
    },
    geocoding: {
      apiKey: 'AIza...',               // or GOOGLE_GEOCODING_API_KEY / GOOGLE_MAPS_API_KEY
    },
  },
};
```

For detailed provider tradeoffs and setup, see [Web Search Providers](./src/custom/web/docs/search-providers.md) and [Address & Geo Services](./src/custom/utilities/docs/address-and-geo-services.md). For database-stored credentials (Meetings, GitHub, Cloud Storage, Connected Chat, eSignature, Communications), see each branch's README.

---

## Usage Examples

### Execute an Action via `ActionEngineServer`

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const engine = ActionEngineServer.Instance;

// 1. Send a single message via MJ Communication Framework
const emailResult = await engine.RunAction({
    ActionName: '__SendSingleMessage',
    Params: [
        { Name: 'Provider', Value: 'SendGrid' },
        { Name: 'MessageType', Value: 'Email' },
        { Name: 'From', Value: 'noreply@example.com' },
        { Name: 'To', Value: 'user@example.com' },
        { Name: 'Subject', Value: 'Weekly Digest' },
        { Name: 'Body', Value: '<p>Your weekly summary is ready.</p>' },
    ],
    ContextUser: currentUser,
});

// 2. Retrieve & persist a meeting transcript from Zoom, Teams, or Google Meet
const transcriptResult = await engine.RunAction({
    ActionName: 'Get Meeting Transcript',
    Params: [
        { Name: 'JoinUrl', Value: 'https://us02web.zoom.us/j/12345678901' },
        { Name: 'Title', Value: 'Architecture Review' },
    ],
    ContextUser: currentUser,
});

// 3. Run a governed stored query
const queryResult = await engine.RunAction({
    ActionName: 'Run Stored Query',
    Params: [
        { Name: 'QueryName', Value: 'Active Customers By Region' },
        { Name: 'Parameters', Value: { Region: 'EMEA' } },
    ],
    ContextUser: currentUser,
});
```

### Action Execution Flow

```mermaid
sequenceDiagram
    participant Caller as Caller (Agent / Workflow)
    participant Engine as ActionEngineServer
    participant Factory as MJGlobal.ClassFactory
    participant Action as CoreAction subclass
    participant Service as Underlying Service / Driver

    Caller->>Engine: RunAction({ ActionName, Params, ContextUser })
    Engine->>Factory: Resolve registered class for ActionName
    Factory-->>Engine: Action instance
    Engine->>Action: InternalRunAction(params)
    Action->>Action: Extract & validate parameters
    Action->>Service: Delegate to service / framework class
    Service-->>Action: Result
    Action->>Action: Build ActionResultSimple + output params
    Action-->>Engine: { Success, Message, ResultCode, Params }
    Engine-->>Caller: ActionResult
```

---

## Key Dependencies

- **MemberJunction Core & Framework:** `@memberjunction/actions`, `@memberjunction/actions-base`, `@memberjunction/core`, `@memberjunction/core-entities`, `@memberjunction/global`, `@memberjunction/credentials`, `@memberjunction/storage`, `@memberjunction/network-utils`
- **AI, Search & Data Engines:** `@memberjunction/ai`, `@memberjunction/ai-agents`, `@memberjunction/ai-prompts`, `@memberjunction/aiengine`, `@memberjunction/ai-mcp-client`, `@memberjunction/ai-vector-sync`, `@memberjunction/ai-diagrams`, `@memberjunction/ai-bridge-server`, `@memberjunction/clustering-engine`, `@memberjunction/search-engine`, `@memberjunction/web-search-engine`, `@memberjunction/code-execution`, `@memberjunction/communication-engine`, `@memberjunction/esignature`, `@memberjunction/integration-engine`, `@memberjunction/lists`, `@memberjunction/record-cloning`, `@memberjunction/record-set-processor`, `@memberjunction/geo-core`
- **Third-Party Libraries:** `d3-*`, `roughjs`, `@dagrejs/dagre`, `mermaid`, `playwright`, `pdfkit`, `pdfjs-dist`, `docx`, `exceljs`, `papaparse`, `xml2js`, `xpath`, `jsonpath-plus`, `jmespath`, `nunjucks`, `marked`, `turndown`, `jsdom`, `dompurify`, `archiver`, `unzipper`, `mathjs`, `zxcvbn`, `zod`, `cosmiconfig`

---

## Related Documentation

- **[@memberjunction/actions-base](../Base/README.md)** — Base classes, interfaces, and metadata engines
- **[@memberjunction/actions](../Engine/README.md)** — Server-side action execution engine
- **[Parent Actions README](../README.md)** — Framework overview and generated actions guide
- **[Parent Actions CLAUDE.md](../CLAUDE.md)** — Design philosophy ("Actions are boundaries, not internal APIs")
- **[Keyset Pagination Guide](../../../guides/KEYSET_PAGINATION_GUIDE.md)** — Seek pagination used by `Scheduled Geocoding`
- **[Communications Guide](../../../guides/COMMUNICATIONS_GUIDE.md)** — Suppression and compliance enforcement in email actions

## Related Guides

- [Building AI Agents Guide](../../../guides/BUILDING_AI_AGENTS_GUIDE.md)
- [Field-Level Security Guide](../../../guides/FIELD_LEVEL_SECURITY_GUIDE.md)
- [Remote Operations Guide](../../../guides/REMOTE_OPERATIONS_GUIDE.md)
