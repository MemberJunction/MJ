# @memberjunction/server

The MemberJunction server package provides the complete API server infrastructure for MemberJunction applications. It delivers both GraphQL and REST APIs with a unified authentication layer, per-request transaction isolation, pluggable authentication providers, scope-based API key authorization, scheduled job orchestration, SQL logging, and built-in AI operation endpoints. This package is the primary integration point between client applications and the MemberJunction data layer.

## Installation

```bash
npm install @memberjunction/server
```

## Overview

MJServer acts as the central API gateway for MemberJunction, sitting between client applications (MJExplorer, external integrations, AI agents) and the SQL Server database via the `@memberjunction/sqlserver-dataprovider`. It initializes database connections, loads entity metadata, builds a GraphQL schema from dynamically discovered resolver modules, optionally exposes a REST API, and manages the full request lifecycle including authentication, per-request provider isolation, and transaction management.

```mermaid
flowchart TD
    subgraph Clients["Client Applications"]
        EX[MJ Explorer]
        EXT[External Apps]
        AI[AI Agents / MCP]
    end

    subgraph MJServer["@memberjunction/server"]
        direction TB
        AUTH[Authentication Layer]
        GQL[GraphQL API - Apollo Server]
        REST[REST API - Express Routes]
        CTX[Request Context & Provider Factory]
        RES[Resolver Layer]
        SCHED[Scheduled Jobs Service]
        SQLLOG[SQL Logging Manager]
    end

    subgraph Data["Data Layer"]
        SQLP[SQL Server Data Provider]
        DB[(SQL Server Database)]
    end

    Clients --> AUTH
    AUTH --> GQL
    AUTH --> REST
    GQL --> CTX
    REST --> CTX
    CTX --> RES
    RES --> SQLP
    SQLP --> DB
    SCHED --> SQLP

    style Clients fill:#2d6a9f,stroke:#1a4971,color:#fff
    style MJServer fill:#7c5295,stroke:#563a6b,color:#fff
    style Data fill:#2d8659,stroke:#1a5c3a,color:#fff
```

### Key Features

- **Dual API Support**: GraphQL (Apollo Server) and REST APIs with consistent authentication and authorization
- **Pluggable Authentication**: Support for Azure AD/Entra ID (MSAL), Auth0, Okta, AWS Cognito, and Google via the `IAuthProvider` interface
- **API Key Authorization**: User-level (`X-API-Key`) and system-level (`x-mj-api-key`) API keys with scope-based access control
- **Per-Request Provider Isolation**: Each GraphQL request receives its own `SQLServerDataProvider` instance for transaction safety
- **Multi-Database Support**: Separate read-write and read-only database connection pools
- **Transaction Management**: Automatic transaction wrapping for GraphQL mutations with savepoint support
- **Scheduled Jobs**: Built-in job scheduler with configurable polling, concurrency limits, and lock management
- **SQL Logging**: Real-time SQL statement capture with session management, user filtering, and migration-format output
- **AI Integration**: Resolvers for AI prompt execution, agent orchestration, text embeddings, and Skip AI
- **Real-time Support**: WebSocket subscriptions via `graphql-ws`
- **Response Compression**: Negotiated Brotli (`br`) and gzip compression with weak `ETag` / `304` handling and a bounded pre-compressed response cache
- **Encryption Handling**: Transparent field-level encryption/decryption with configurable API exposure policies
- **CloudEvents**: Optional CloudEvent emission for entity lifecycle events
- **Telemetry**: Configurable server-side telemetry with multiple verbosity levels
- **Extensible Architecture**: Custom resolvers, entity subclasses, and new user handling via `@RegisterClass`
- **Server Extensions**: Plugin architecture for auto-discovering and loading extension modules (webhooks, messaging adapters, custom integrations) via `@RegisterClass` + `mj.config.cjs`

## Configuration

MJServer uses a layered configuration system with the following priority (highest to lowest):

1. Environment variables
2. `mj.config.cjs` file (discovered via [cosmiconfig](https://github.com/cosmiconfig/cosmiconfig))
3. `DEFAULT_SERVER_CONFIG` hardcoded defaults

### Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `DB_HOST` | Database server hostname | `localhost` |
| `DB_PORT` | Database server port | `1433` |
| `DB_DATABASE` | Database name | (required) |
| `DB_USERNAME` | Database username | (required) |
| `DB_PASSWORD` | Database password | (required) |
| `DB_READ_ONLY_USERNAME` | Read-only connection username | (optional) |
| `DB_READ_ONLY_PASSWORD` | Read-only connection password | (optional) |
| `DB_TRUST_SERVER_CERTIFICATE` | Trust self-signed certs | `false` |
| `DB_INSTANCE_NAME` | Named SQL Server instance | (optional) |
| `MJ_CORE_SCHEMA` | MJ metadata schema name | `__mj` |
| `GRAPHQL_PORT` | Server listen port | `4000` |
| `GRAPHQL_ROOT_PATH` | GraphQL endpoint path | `/` |
| `GRAPHQL_BASE_URL` | Server base URL | `http://localhost` |
| `MJAPI_PUBLIC_URL` | Public callback URL (e.g. ngrok) | (optional) |
| `ENABLE_INTROSPECTION` | Allow GraphQL introspection | `false` |
| `MJ_API_KEY` | System-level API key | (optional) |
| `TENANT_ID` | Azure AD tenant ID | (optional) |
| `WEB_CLIENT_ID` | Azure AD client ID | (optional) |
| `AUTH0_DOMAIN` | Auth0 domain | (optional) |
| `AUTH0_CLIENT_ID` | Auth0 client ID | (optional) |
| `AUTH0_CLIENT_SECRET` | Auth0 client secret | (optional) |
| `WEBSITE_RUN_FROM_PACKAGE` | Azure read-only filesystem flag | (optional) |
| `MJ_REST_API_ENABLED` | Enable/disable REST API | (from config) |
| `MJ_REST_API_INCLUDE_ENTITIES` | Comma-separated entity include list | (optional) |
| `MJ_REST_API_EXCLUDE_ENTITIES` | Comma-separated entity exclude list | (optional) |
| `MJ_TELEMETRY_ENABLED` | Enable server telemetry | `true` |
| `MJ_REALTIME_ENABLED` | Enable WebRTC SDP broker router (`/realtime/sdp-exchange`) | `true` |
| `METADATA_CACHE_REFRESH_INTERVAL` | Metadata refresh interval (ms) | `180000` |
| `MJ_SESSION_JANITOR_ENABLED` | Run the AI Agent Session janitor's periodic tick — see [Idle databases](#idle-databases-serverless-sql-auto-pause) | `true` |
| `MJ_SESSION_JANITOR_SWEEP_INTERVAL_MS` | How often the session janitor ticks (ms, greater than 0) | `60000` |
| `MJ_BRIDGE_RECONCILER_ENABLED` | Repeat the realtime bridge orphan reconcile (the startup pass always runs) | `true` |
| `MJ_BRIDGE_RECONCILER_SWEEP_INTERVAL_MS` | How often it repeats (ms, greater than 0) | `600000` |
| `MJ_HANDOFF_OFFER_EXPIRY_ENABLED` | Run the 15-second expiry sweep over human-handoff offers | `true` |
| `MJ_HANDOFF_OFFER_EXPIRY_SWEEP_INTERVAL_MS` | How often it runs (ms, greater than 0) | `15000` |
| `MJ_CONVERSATION_DETAIL_RECONCILER_ENABLED` | Repeat the orphaned conversation detail reconcile (the startup pass always runs) | `true` |
| `MJ_CONVERSATION_DETAIL_RECONCILER_SWEEP_INTERVAL_MS` | How often it repeats (ms, greater than 0) | `300000` |
| `MJ_AGENT_RUN_WATCHDOG_SWEEP_INTERVAL_MS` | How often the agent-run watchdog sweeps for orphaned runs, once this process has run an agent (ms); `0` = startup sweep only | `300000` |
| `MJ_DEFAULT_LOCAL_EMBEDDING_MODEL` | `MJ: AI Models` name every process embeds locally with — see [Changing the local embedding model](#changing-the-local-embedding-model) | highest-PowerRank active local model |
| `MJ_LOG_GRAPHQL_VARIABLES` | Enable redacted verbose echo of GraphQL variables to stdout — see [Debugging GraphQL requests](#debugging-graphql-requests) | `false` |
| `MJ_COMMS_HMAC_SECRET` | Secret that signs and verifies Communications click-tracking links and open pixels. Long random value, identical on every instance. Unset: links are not rewritten, `/comms/click` rejects every request, and open pixels are unsigned — see [Communications](#communications) | (optional) |
| `COMMUNICATION_VENDOR_WEBHOOK_KEY__SENDGRID` | SendGrid Event Webhook public verification key for `POST /comms/webhooks/sendgrid`. Unset: that route answers `401` | (optional) |
| `MJ_COMMS_PREFERENCE_ELEMENT_SRC` | URL of the `<mj-comms-preference-center>` element bundle used by `GET /comms/preferences/:token` | bundle from `@memberjunction/ng-communications`, else the built-in page |
| `MJ_ENABLE_USER_IMPERSONATION` | Infrastructure opt-in for Generic User Impersonation (`'true'` enables; `'false'` emergency kill switch overrides `mj.config.cjs`) — see [User Impersonation](#user-impersonation) | `false` |
| `MJ_USER_IMPERSONATION_ALLOW_WRITES` | Opt-in allowing triple-gated `ActAs` write mode when `MJ_ENABLE_USER_IMPERSONATION=true` and caller holds direct `User Impersonation: Act As (Allow Writes)` | `false` |
| `MJ_USER_IMPERSONATION_MAX_TTL_MINUTES` | Upper TTL bound (minutes, clamped to `5..60`) for temporary impersonation API keys | `60` |

### Configuration File (`mj.config.cjs`)

```javascript
module.exports = {
  dbHost: 'myserver.database.windows.net',
  dbDatabase: 'MemberJunction',
  dbUsername: 'mj_user',
  dbPassword: 'secret',
  mjCoreSchema: '__mj',
  graphqlPort: 4000,

  userHandling: {
    autoCreateNewUsers: true,
    newUserLimitedToAuthorizedDomains: false,
    // 'UI' is the end-user role. Do NOT add 'Developer' or 'Integration' here: on the baseline
    // seed both hold unfiltered update on MJ: Users, so an auto-provisioned user could set their
    // own Type to 'Owner' (issue #4260).
    newUserRoles: ['UI'],
    // Matched against User.Name first, then User.Email. Defaults to 'System', the seeded system user.
    contextUserForNewUserCreation: 'System',
    CreateUserApplicationRecords: true,
  },

  databaseSettings: {
    connectionTimeout: 45000,
    requestTimeout: 30000,
    metadataCacheRefreshInterval: 180000,
    connectionPool: {
      max: 50,
      min: 5,
      idleTimeoutMillis: 30000,
      acquireTimeoutMillis: 30000,
    },
  },

  // Engine pre-warm during startup: 'full' (all @RegisterForStartup engines run at
  // boot — MJAPI's default) or 'task' (skip pre-warm; engines lazy-load on first
  // touch — the CLI/mj-sync/CodeGen default). MJ_STARTUP_MODE overrides per
  // invocation. See packages/MJAPI/CLAUDE.md "Startup Mode" for the full
  // precedence chain and trade-offs.
  startup: {
    mode: 'full',
  },

  restApiOptions: {
    enabled: true,
    includeEntities: ['User*', 'Entity*'],
    excludeEntities: ['Password', 'APIKey*'],
    includeSchemas: ['public'],
    excludeSchemas: ['internal'],
  },

  scheduledJobs: {
    enabled: true,
    systemUserEmail: 'system@example.com',
    maxConcurrentJobs: 5,
  },

  // Background sweeps — see "Idle databases" below and the Serverless Database Auto-Pause guide
  agentSessions: {
    janitor: {
      enabled: true,              // env: MJ_SESSION_JANITOR_ENABLED
      sweepIntervalMs: 60000,     // env: MJ_SESSION_JANITOR_SWEEP_INTERVAL_MS
      closeThresholdMinutes: 15,  // a session idle longer than this is closed
    },
    bridgeReconciler: {
      enabled: true,              // env: MJ_BRIDGE_RECONCILER_ENABLED
      sweepIntervalMs: 600000,    // env: MJ_BRIDGE_RECONCILER_SWEEP_INTERVAL_MS
    },
    handoffOfferExpiry: {
      enabled: true,              // env: MJ_HANDOFF_OFFER_EXPIRY_ENABLED
      sweepIntervalMs: 15000,     // env: MJ_HANDOFF_OFFER_EXPIRY_SWEEP_INTERVAL_MS
    },
  },
  conversationDetailReconciler: {
    enabled: true,                // env: MJ_CONVERSATION_DETAIL_RECONCILER_ENABLED
    sweepIntervalMs: 300000,      // env: MJ_CONVERSATION_DETAIL_RECONCILER_SWEEP_INTERVAL_MS
  },

  // Agent-run watchdog — heartbeat only while a run is in flight; the sweep runs once any agent has run
  agentRunWatchdog: {
    sweepIntervalMs: 300000,      // env: MJ_AGENT_RUN_WATCHDOG_SWEEP_INTERVAL_MS; 0 = startup sweep only
    heartbeatIntervalMs: 30000,   // liveness stamp for this process's in-flight runs
    staleThresholdMinutes: 5,     // a Running run with no heartbeat for this long is force-failed
  },

  sqlLogging: {
    enabled: true,
    allowedLogDirectory: './logs/sql',
    maxActiveSessions: 5,
    sessionTimeout: 3600000,
  },

  telemetry: {
    enabled: true,
    level: 'standard',  // 'minimal' | 'standard' | 'verbose' | 'debug'
  },

  // Template data that prompt runs store — see "Prompt run template data" below
  aiPromptRuns: {
    templateDataCapture: 'None',  // 'None' | 'Referenced' | 'Full'
  },

  // Realtime WebRTC SDP broker router (/realtime/sdp-exchange)
  // Enabled by default; can be disabled via MJ_REALTIME_ENABLED=false or realtime.enabled: false
  realtime: {
    enabled: true,
  },

  // Daily AI and message limits per user — see "Usage and read limits" below
  usage: {
    DailyCostUsd: 10,
    DailyRecipients: 100,
  },

  // Debugging — see "Debugging GraphQL requests" below
  loggingSettings: {
    graphql: {
      logVariables: false, // env override: MJ_LOG_GRAPHQL_VARIABLES
    },
  },
};
```

### Changing the local embedding model

The `MJ_DEFAULT_LOCAL_EMBEDDING_MODEL` environment variable picks the model that embeds agent notes
and examples, tags, queries and components, e.g. `MJ_DEFAULT_LOCAL_EMBEDDING_MODEL='EmbeddingGemma 2 (Local)'`.
It is an environment variable, not an `mj.config.cjs` key, because every process that embeds (MJAPI,
the `mj` CLI, MCP/A2A servers, workers) must agree on it; set it in `.env` or the deployment
environment and restart. Unset, the highest-PowerRank active local model is used. A name that matches
no active local model turns local embedding off, with an error in the log.

When it changes, vectors stored by the old model are left out of the in-memory indexes until they are
re-embedded, and a record re-embeds on its next save. Run the **Re-embed Local Vectors** action to
move them all at once, then restart the MJ server processes so their in-memory indexes reload:

```bash
mj ai actions run -n "Re-embed Local Vectors" --param "DryRun=true"   # count what is stale
mj ai actions run -n "Re-embed Local Vectors"                         # re-embed it
mj ai actions run -n "Re-embed Local Vectors" --param "Force=true"    # re-embed everything, e.g. after
                                                                      # an upgrade changed a model's vectors
```

Each run is recorded in `MJ: Process Runs`, with a detail row for every record it touched.

Entity search vectors (`MJ: Entity Record Documents`) belong to their Entity Document's Vector Index;
re-point the Entity Document and run entity vector sync for those.

### Prompt run template data (`aiPromptRuns`)

`aiPromptRuns.templateDataCapture` is the server default for the template inputs that a prompt run stores in `AIPromptRun.Messages`:

| Value | What a run stores |
|---|---|
| `'None'` (default) | Top-level key names and byte sizes only, no values |
| `'Referenced'` | Only the keys that the prompt's templates read |
| `'Full'` | All keys |

A value on the prompt (`AIPrompt.TemplateDataCapture`) or on the call (`AIPromptParams.TemplateDataCapture`) overrides it. MJServer checks the value when it starts: any other value stops MJAPI with `Configuration validation failed`. For the full rules, see [Template data capture](../AI/Prompts/README.md#template-data-capture) in the AI Prompts README.

### Usage and read limits (`usage`, `limits`)

These limits are on by default. Raise them in `mj.config.cjs`, then restart MJAPI:

```javascript
module.exports = {
  usage: {
    DailyCostUsd: 10,      // US dollars of direct AI use per user per day
    DailyRecipients: 100,  // message recipients per user per day
  },
  limits: {
    ResourceGuards: {
      MaxViewRows: 100_000,
      MaxQueryRows: 10_000,
    },
  },
};
```

Setting `MaxViewRows`, `MaxQueryRows`, `MaxResultBytes`, `MaxBatchItems` or `MaxBatchBytes` to `0` turns that one limit off; the others still apply. For example, `MaxViewRows: 0` lets a view return any number of rows, but the response is still bounded by `MaxResultBytes` (16 MiB) unless that is set to `0` too. `MaxVectorBatchSize` and the `usage` settings take a positive number. The `usage` names are case-sensitive, and MJServer ignores names that it doesn't recognize.

#### A user hit a limit: which setting to raise

| What the user or server log shows | Setting | Default |
|---|---|---|
| `Usage limit exceeded: daily AI cost budget.` or `Usage limit exceeded: daily AI budget reached.` | `usage.DailyCostUsd` (see the note below) | `10` |
| `Message could not be authorized` from **Send Single Message** (result code `MESSAGE_REFUSED`). The server log gives the reason: `Usage limit exceeded: daily message recipient limit.` | `usage.DailyRecipients` | `100` |
| The same message, with `Recipient policy refused this message.` in the server log | Not a limit. `usage.AllowedDomains` or `usage.AllowedRecipients` doesn't allow the address. | n/a |
| The same message, with no reason in the server log | Not a limit. An address isn't valid, or the action ran without a user. | n/a |
| `Read limit exceeded: ...`, naming the setting in brackets (for example `Read limit exceeded: view result exceeded the 100,000-row limit (MaxViewRows). Request a smaller page.`) | That `limits.ResourceGuards` setting (see [Read limits](#read-limits)) | see below |
| `Resource limit exceeded.` (a batch with too many views or queries) or `GraphQL document exceeds maximum read batch size of 100.` | `limits.ResourceGuards.MaxBatchItems` | `100` |
| `Embedding batch limit exceeded.` | `limits.ResourceGuards.MaxVectorBatchSize` | `500` |
| `Usage limit exceeded: maximum concurrent AI requests (10).` | None. Each user can have 10 direct AI calls running at once. | `10` |
| `Usage accounting is unavailable.` in the server log | Not a limit. Redis is configured or required (`usage.RequireRedis`) but can't be reached. | n/a |

> **The daily AI limit is the lower of two settings.** `limits.Budgets.PerUserPerDay.MaxCostUsd` also applies to these calls when it is set (it is unset by default). Setting it to `250` changes nothing while `usage.DailyCostUsd` is still `10`, so raise both.

#### What counts toward the daily limits

- **`usage.DailyCostUsd`** limits direct AI calls: `ExecuteSimplePrompt`, `RunAIPrompt`, `EmbedText`, `{% AIPrompt %}` tags in templates, scheduled user routines, and the Canon learning actions.
  - The cost is estimated before the call and replaced with the actual cost afterwards, so a call is refused when its estimate is more than the user has left.
  - The cost of the user's AI agent runs that day counts too. This limit never stops an agent run, but a user who runs many agents can use up the amount and lose direct AI calls until the next day. Agent runs have their own limits in [`limits.Budgets`](../../docs/limits-config-and-sweep.md).
  - `ExecuteSimplePrompt`, `RunAIPrompt` and `EmbedText` calls made with the system API key (`x-mj-api-key`) are exempt.
- **`usage.DailyRecipients`** counts every recipient of the Send Single Message action. A message that the provider rejects is not counted. One whose delivery ends in an error still is, because it may have been sent.
- **Reset:** both start again at midnight UTC. Set `limits.Budgets.PerUserPerDay.DayBoundaryTimezone` to use another time zone.
- **More than one server:** without Redis, each MJAPI process keeps its own counts and loses them on restart. Configure Redis to share them.

#### Read limits

These apply to reads that a client requests through GraphQL, REST, MCP or A2A. The system user and MJ's own server reads are not limited.

| `limits.ResourceGuards` setting | Default | Limits |
|---|---|---|
| `MaxViewRows` | `100_000` | Rows from one view, and from one saved query. Asking for more is refused. So is a view that has more rows, unless the request sets `MaxRows` or the entity sets `UserViewMaxRows`; those return one page. When the entity's `UserViewMaxRows` cuts a result short and the request set no `MaxRows`, the result has `RowLimitApplied: true`. |
| `MaxQueryRows` | `10_000` | Rows from one ad-hoc SQL query. Saved queries use `MaxViewRows`. |
| `MaxResultBytes` | `16 * 1024 * 1024` | Size of one result |
| `MaxBatchItems` | `100` | Views or queries in one request |
| `MaxBatchBytes` | `32 * 1024 * 1024` | Combined size of the results of one request |
| `MaxVectorBatchSize` | `500` | Texts in one `EmbedText` call |

`0` turns any of these off except `MaxVectorBatchSize`. The messages a client sees when a read is refused:

| Setting | Message |
|---|---|
| `MaxViewRows` | `Read limit exceeded: view result exceeded the 100,000-row limit (MaxViewRows). Request a smaller page.` |
| `MaxQueryRows` | `Read limit exceeded: query result exceeded the 10,000-row limit (MaxQueryRows). Request a smaller page.` |
| `MaxResultBytes` | `Read limit exceeded: response exceeded the 16 MiB single-result byte limit (MaxResultBytes). Request fewer columns or a smaller page.` |
| `MaxBatchItems` | `Read limit exceeded: batch exceeded the 100-item limit (MaxBatchItems). Split the request into smaller batches.` A batch refused before it starts returns `Resource limit exceeded.`, and a GraphQL document with too many reads is refused with `GraphQL document exceeds maximum read batch size of 100.` (code `OPERATION_LIMIT_EXCEEDED`). |
| `MaxBatchBytes` | `Read limit exceeded: batch exceeded the 32 MiB aggregate byte limit (MaxBatchBytes). Request fewer columns or split the batch.` |

The numbers in the messages are the configured values.

### Debugging GraphQL requests

By default, MJServer logs only the GraphQL `operationName` for each incoming request. The `variables` payload is **never** logged in the default configuration — this protects credentials and other sensitive material from leaking into container logs, cloud log aggregators, or `tail -f` sessions.

For local debugging, you can enable a **redacted verbose echo** of variables via the `loggingSettings.graphql.logVariables` flag (or the `MJ_LOG_GRAPHQL_VARIABLES=true` environment variable). When enabled:

- A second log line is emitted per root resolver call: `{ operation: '<name>', args: { ... } }`
- Fields on `Create<X>Input` / `Update<X>Input` that map to an entity column with `EntityFieldInfo.Encrypt=true` are redacted automatically (metadata-driven).
- Fields or parameters explicitly marked with the `@NoLog` decorator are redacted manually (for custom resolvers and non-metadata-bound args).
- A boot-time audit warns about every custom-resolver `@Arg` that is neither metadata-bound nor `@NoLog`-marked, so authors know which arguments will appear in plaintext while the flag is active.
- The first call into any such resolver also emits a one-time runtime warning naming the un-decorated args.

**Security notes:**

- This flag is opt-in and defaults to `false` in every environment regardless of `NODE_ENV`. Never set it to `true` in production.
- It does NOT re-enable the historical variables leak. The default-config log line emits operation name only; the verbose echo is a separate, redaction-aware path.
- Custom resolvers that accept sensitive arguments (e.g. credential-test mutations) should mark those parameters with `@NoLog` from `@memberjunction/server` so they remain redacted even when verbose logging is on.

**Enabling for a single session:**

```bash
MJ_LOG_GRAPHQL_VARIABLES=true npm run start
```

**Enabling persistently via `mj.config.cjs`:**

```javascript
loggingSettings: {
  graphql: {
    logVariables: true,
  },
}
```

**Applying `@NoLog` to a custom resolver:**

```typescript
import { NoLog } from '@memberjunction/server';

@Mutation(() => Boolean)
async TestCredential(
  @Arg('accessToken') @NoLog accessToken: string,
  @Ctx() ctx: AppContext,
): Promise<boolean> {
  // ...
}
```

```typescript
import { InputType, Field } from 'type-graphql';
import { NoLog } from '@memberjunction/server';

@InputType()
export class MyInput {
  @Field(() => String) @NoLog Token: string;
  @Field(() => String) Description: string;
}
```

### Realtime WebRTC Broker Configuration

MemberJunction provides a built-in WebRTC SDP broker router mounted at `/realtime/sdp-exchange`. This endpoint enables browser clients to negotiate full-duplex audio and data channels with realtime models (such as Gemini Live 3.8 and OpenAI Realtime) via proxy sessions.

#### Why Realtime is Enabled by Default

`realtime.enabled` defaults to `true`. This decision was made because:
1. **Safe by Design**: The broker endpoint is protected by single-use ticket redemption via `RealtimeProxyRegistry`. Inbound requests cannot initiate or hijack sessions without an ephemeral ticket issued through an authenticated GraphQL session (`StartRealtimeClientSession`).
2. **Zero-Friction Realtime UX**: Voice co-agents, live audio, and collaborative whiteboards work out of the box without requiring operators to discover and configure esoteric flags.

#### Disabling Realtime

Operators running an API server strictly as a headless GraphQL/REST backend without realtime media requirements can disable the broker route in either of two ways:

1. **Environment Variable**:
   ```bash
   MJ_REALTIME_ENABLED=false
   ```
2. **`mj.config.cjs`**:
   ```javascript
   module.exports = {
     // ...
     realtime: {
       enabled: false,
     },
   };
   ```

When disabled, the `/realtime/sdp-exchange` Express route is not mounted, and incoming requests to that path return standard 404 responses.

### LiveKit Egress & Canonical Recording Registration

MJServer integrates LiveKit egress recording (`@memberjunction/livekit-room-server`) with `@memberjunction/storage` (`MJ: Files`) through `src/resolvers/meetingRecordingStorage.ts` and `src/resolvers/meetingRecordingRegistration.ts`:

- **Storage resolution & start helpers (`meetingRecordingStorage.ts`)**: `ResolveMeetingRecordingStorage` and `BuildEgressSink` build the LiveKit egress upload sink (`AWS S3 Storage`, `Google Cloud Storage`, `Azure Blob Storage`, or `ServerConfigured`) from the `MJ: File Storage Providers` record referenced by `MJ_MEETING_RECORDING_STORAGE_PROVIDER`. `StartMeetingRoomRecording` (harmonized onto canonical `MeetingRecordingMode`: `'Composite' | 'AudioOnly' | 'PerTrack'` with multi-segment pause/resume via `PauseMeetingRoomRecording`, `ResumeMeetingRoomRecording`, and `GetMeetingRecordingStorageStatus`), `StartAudioOnlyRoomRecording`, and `StartTrackEgressRecording` generate storage-driver-aligned object keys so egress outputs match MJStorage reads, and `StopAndRegisterEgressRecording` stops and registers an active egress in one step.
- **Canonical file registration (`meetingRecordingRegistration.ts`)**: `RegisterEgressRecordingFile` registers composite, audio-only, and per-track egress artifacts (classified by `MeetingRecordingMode`) into `MJ: Files` (inferring MIME types via `ResolveRecordingContentType` and returning `RecordingFileID`, `ProviderID`, `ProviderKey`, and `ContentType`), with optional direct-sink pointing or copy-to-canonical transfer when `MJ_MEETING_RECORDING_CANONICAL_STORAGE_PROVIDER` differs from the sink provider. `RegisterMeetingRecordingFile` delegates directly to `RegisterEgressRecordingFile` with `ResolveMeetingConversation: true` to resolve or create the room's Meeting-Room Conversation, update `MJ: Meeting Recording Segments`, and stamp `Conversation.RecordingFileID`.



## Usage

### Basic Server Setup

Import the `serve` function and provide paths to your custom resolver modules. The server automatically includes its own built-in resolvers.

```typescript
import { serve } from '@memberjunction/server';
import { resolve } from 'node:path';

const localPath = (p: string) => resolve(__dirname, p);

const resolverPaths = [
  'resolvers/**/*Resolver.{js,ts}',
  'generic/*Resolver.{js,ts}',
  'generated/generated.ts',
];

serve(resolverPaths.map(localPath));
```

### Advanced Server Options

The `serve` function accepts an optional `MJServerOptions` object for lifecycle hooks and REST API overrides.

```typescript
import { serve, createApp, MJServerOptions } from '@memberjunction/server';

const options: MJServerOptions = {
  onBeforeServe: async () => {
    // Custom initialization after schema is built, before HTTP listen
    console.log('Server is about to start...');
  },
  restApiOptions: {
    enabled: true,
    includeEntities: ['User*', 'Entity*'],
    excludeEntities: ['Password', 'APIKey*'],
  },
};

serve(resolverPaths.map(localPath), createApp(), options);
```

### Custom New User Handling

Override the default new user creation behavior by subclassing `NewUserBase` and registering it with a higher priority.

```typescript
import { RegisterClass } from '@memberjunction/global';
import { NewUserBase } from '@memberjunction/server';

@RegisterClass(NewUserBase, undefined, 1)
export class CustomNewUserHandler extends NewUserBase {
  public override async createNewUser(
    firstName: string,
    lastName: string,
    email: string
  ) {
    // Custom logic: create linked records, assign roles, etc.
    return super.createNewUser(firstName, lastName, email, 'Other');
  }
}
```

Import the file before calling `serve` to ensure registration:

```typescript
import './auth/customNewUserHandler';
import { serve } from '@memberjunction/server';
// ...
serve(resolverPaths);
```

## Architecture

### Request Lifecycle

```mermaid
sequenceDiagram
    participant C as Client
    participant A as Auth Layer
    participant CF as Context Factory
    participant R as Resolver
    participant P as SQLServerDataProvider
    participant DB as SQL Server

    C->>A: Request (Bearer token / API key)
    A->>A: Validate JWT or API key
    A->>A: Resolve UserInfo from UserCache
    A->>CF: Create request context
    CF->>P: New per-request provider instance
    P->>P: Reuse cached metadata
    CF->>R: Pass AppContext with providers
    R->>P: Execute operations
    P->>DB: SQL queries within transaction
    DB-->>P: Results
    P-->>R: Entity objects / data
    R-->>C: GraphQL / REST response
    Note over P,DB: Transaction auto-committed on success, rolled back on error
```

### Startup and Health Checks

`Serve()` binds its port before it boots, behind a startup gate, so a slow start answers probes instead of refusing connections:

| Path (under `MJAPI_BASE_PATH`) | While starting | Once ready |
|---|---|---|
| `/healthcheck` (readiness) | `503` with `{ status: 'starting', phase, phaseElapsedMs, elapsedMs }` (`status: 'failed'` if the boot threw) | `200` `{ status: 'ok' }` |
| `/healthcheck/live` (liveness) | `200` | `200` |
| anything else, including WebSocket upgrades | `503` with `Retry-After` | handled by the app |

`/healthcheck` keeps meaning "serve traffic", so load balancers, the Explorer reconnect poll and the MJAPI image's `HEALTHCHECK` work unchanged. Platforms that restart a container which is not live within a time limit can point their liveness probe at `/healthcheck/live`. A port already in use now fails at the start of boot rather than the end. A boot that throws logs the phase it failed in; the error text is not served.

A boot that loads no entity metadata fails too, in the `Checking entity metadata` phase. Metadata loading logs a failed read and carries on, so without this check such a server reported ready and then failed every request that needs metadata. The log line names the cause (the last metadata load error, or that the `MJ_Metadata` dataset held no entities).

### Per-Request Provider Isolation

Each GraphQL request receives its own `SQLServerDataProvider` instance, ensuring complete transaction isolation between concurrent requests. Metadata is cached and reused across providers for efficiency.

```typescript
// Automatically created per request in context.ts:
const provider = new SQLServerDataProvider();
await provider.Config({
  connectionPool: pool,
  MJCoreSchemaName: '__mj',
  ignoreExistingMetadata: false,  // Reuse cached metadata
});

// Included in AppContext for resolvers:
context.providers = [
  { provider: readWriteProvider, type: 'Read-Write' },
  { provider: readOnlyProvider, type: 'Read-Only' },  // if configured
];
```

### Authentication Architecture

MJServer uses a pluggable authentication provider system built on the `IAuthProvider` interface and `AuthProviderFactory`.

```mermaid
flowchart LR
    subgraph Providers["Auth Providers"]
        MSAL[MSAL / Azure AD]
        A0[Auth0]
        OK[Okta]
        COG[AWS Cognito]
        GOOG[Google]
    end

    subgraph Factory["AuthProviderFactory"]
        REG[Provider Registry]
        CACHE[Issuer Cache]
    end

    subgraph Auth["Authentication Flow"]
        JWT[JWT Token]
        APIKEY[API Key]
        SYS[System API Key]
    end

    JWT --> REG
    REG --> Providers
    APIKEY --> VAL[API Key Engine]
    SYS --> SYSUSER[System User Lookup]

    style Providers fill:#2d6a9f,stroke:#1a4971,color:#fff
    style Factory fill:#7c5295,stroke:#563a6b,color:#fff
    style Auth fill:#b8762f,stroke:#8a5722,color:#fff
```

Providers are registered via `@RegisterClass(BaseAuthProvider, 'type-key')` and automatically discovered at startup. Each provider implements:

- `validateConfig()` -- Validates required configuration
- `getSigningKey()` -- Retrieves JWKS signing keys with retry logic
- `extractUserInfo()` -- Extracts email, name from provider-specific JWT claims
- `matchesIssuer()` -- Matches JWT `iss` claim to the provider

Configure providers in `mj.config.cjs` under `authProviders` or via environment variables (see Configuration section).

#### Verified email addresses

The server finds the MJ user by the email address in the token. Email-verification claims are normalized consistently across MJServer (global and per-provider rules) and the MCP server using both OIDC `email_verified` and Microsoft Entra ID `xms_edov`:

- `true`, `1`, `"true"`, or `"1"` (trimmed, case-insensitive) means **verified** (`true`).
- `false`, `0`, `"false"`, `"0"`, any other non-empty text, non-`1` numbers, or non-primitive values mean **unverified** (`false`).
- Missing, `null`, or blank string means **omitted** (`undefined`).
- If **either** `email_verified` or `xms_edov` normalizes to `false`, the token is **always refused** in every mode (even when global and per-provider `requireVerifiedEmail` are both off). This check runs before user lookup and before automatic user creation.

Strict verification can be enabled in two ways, which combine cleanly:

1. **Global policy (`userHandling.requireVerifiedEmail: true` or `userHandling.inviteOnly: true`)**: applies to all external providers. Tokens must assert a verified claim (`email_verified` or `xms_edov` normalizing to `true`), except MJ-issued magic-link tokens (`mj_magic_link: true`) and providers explicitly listed in `userHandling.verifiedEmailOptionalProviders` when both claims are omitted.
2. **Per-provider policy (`authProviders[].requireVerifiedEmail: true`, default `false`)**: applies to a specific provider entry (and to MCP bearer and OAuth proxy validation for that provider). When enabled:
   - The token must carry a verified claim (`email_verified` or `xms_edov` normalizing to `true`), or be an MJ magic-link token when claims are omitted. `userHandling.verifiedEmailOptionalProviders` does **not** bypass a provider's explicit `requireVerifiedEmail: true`.
   - Only the token's `email` claim is used to find the user. Fallback claims such as `preferred_username`, `cognito:username`, `unique_name`, or `upn` are not used.

```javascript
authProviders: [
  {
    name: 'auth0',
    type: 'auth0',
    issuer: 'https://tenant.auth0.com/',
    audience: 'your-client-id',
    jwksUri: 'https://tenant.auth0.com/.well-known/jwks.json',
    clientId: 'your-client-id',
    domain: 'tenant.auth0.com',
    requireVerifiedEmail: true,
  },
]
```

Turn per-provider `requireVerifiedEmail` on for providers that let people sign up with an unverified address (for example Auth0 database connections, Okta self-service registration, Cognito), or enable global `userHandling.requireVerifiedEmail` / `userHandling.inviteOnly` to require verification across all providers.

When both global and per-provider `requireVerifiedEmail` are off, a token that omits both `email_verified` and `xms_edov` is accepted.

**Where to set per-provider `requireVerifiedEmail`.** In `mj.config.cjs` the value must be a boolean; any other value stops the server at startup. In `AdditionalConfiguration`, `true` turns the strict rule on; any other value except `false` (for example the text `"true"`) also turns it on and logs an error. A missing value leaves it off.

- **`mj.config.cjs`:** add `requireVerifiedEmail: true` to the provider entry, as in the example above.
- **Environment variables only:** providers that are configured only through environment variables (for example `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID`) cannot turn the per-provider option on, and a metadata row in `MJ: Authentication Providers` sharing the env-discovered `Name` (such as `'auth0'`) is skipped so database writes cannot override server-configured providers. To turn it on, declare the provider in the `authProviders` array of `mj.config.cjs`, or enable global `userHandling.requireVerifiedEmail: true` (or remove the env variables if you manage the provider purely via `MJ: Authentication Providers`). An `authProviders` array in the config file replaces the providers from environment variables.
- **`MJ: Authentication Providers` table:** put `{"requireVerifiedEmail": true}` in `AdditionalConfiguration`. Providers declared in the config file take precedence over database rows sharing the same `Name` (a metadata row with a duplicate `Name` is ignored so database writes cannot override configured providers).

**Which claim gives the address.** The values below come from each provider class's `extractUserInfo`.

| Provider `type` | Address used by the default rule | Per-provider strict rule (`requireVerifiedEmail: true`) |
|---|---|---|
| `auth0` | `email`; when it is missing, `preferred_username` | Only `email`, with `email_verified` (or `xms_edov`) true |
| `okta` | `email`; when it is missing, `preferred_username` | Only `email`, with `email_verified` (or `xms_edov`) true |
| `cognito` | `email`; when it is missing, `cognito:username` | Only `email`, with `email_verified` (boolean or `"true"`) true |
| `msal` (Microsoft Entra ID) | `email`; when it is missing, `preferred_username` | Only `email`, with `xms_edov` (or `email_verified`) true. Configure Entra ID to emit **both** `email` and `xms_edov` optional claims before turning this on. If you must temporarily allow tokens without `xms_edov`, list **only your exact tenant issuer URL** (`https://login.microsoftonline.com/<tenant-id>/v2.0`) in `userHandling.verifiedEmailOptionalProviders` — never the broad provider name `'azure'`. See [`guides/AUTH_PROVIDER_VERIFIED_EMAIL_SETUP.md`](../../guides/AUTH_PROVIDER_VERIFIED_EMAIL_SETUP.md). |
| `google` | `email` | Only `email`, with `email_verified` true |
| `workos` | `email` (from the WorkOS JWT Template); when it is missing, `preferred_username` | Only `email`, with `email_verified` true |
| `magic-link`, `local` | `email` (the server makes these tokens itself) | Magic-link (`mj_magic_link: true`) and local-dev (`local`) tokens are treated as verified internal identities when verification claims are omitted |

In all modes, a token whose `email_verified` or `xms_edov` claim normalizes to `false` is refused. The MCP server (`@memberjunction/ai-mcp-server`) applies the same claim normalizer and per-provider rules to bearer tokens and to the upstream token of its OAuth proxy. In the proxy, the default rule also accepts `unique_name` and `upn` after `preferred_username`.

#### Invite-Only External Authentication (`userHandling.inviteOnly`)

By default, MJServer enables `autoCreateNewUsers: true` and assigns `'UI'` via `newUserRoles` so newly authenticated users can access MJExplorer immediately. For closed / invite-only external deployments, set `userHandling.inviteOnly: true` in `mj.config.cjs`:

```javascript
userHandling: {
  inviteOnly: true,
  // Optional: allow enterprise Entra ID / MSAL tenants whose tokens omit both `email_verified` and `xms_edov`
  // verifiedEmailOptionalProviders: ['azure'],
}
```

When `userHandling.inviteOnly` is `true`, MJServer enforces three fail-closed invariants regardless of inherited `DEFAULT_SERVER_CONFIG` defaults:

1. **Uninvited sign-ins are refused**: `autoCreateNewUsers` is forced to `false`. External IdP users who do not already have an active, pre-provisioned `MJ: Users` record are rejected with a 401 `InviteOnlyAuthenticationError`.
2. **Unverified email claims are refused**: global `userHandling.requireVerifiedEmail` is forced to `true`. External JWTs must carry `email_verified` or `xms_edov` normalizing to `true`. Tokens whose `email_verified` or `xms_edov` claim normalizes to `false` (including `0`, `"0"`, or invalid non-boolean text), or that omit both claims, are refused fail-closed. For enterprise IdPs (such as Microsoft Entra ID tenants) whose tokens omit both claims, list the provider name (`'azure'`) or issuer URL in `verifiedEmailOptionalProviders` — even then, any `email_verified` or `xms_edov` claim normalizing to `false` is always refused, and a per-provider `requireVerifiedEmail: true` setting still requires a verified `email` claim.
3. **No auto-granted UI roles**: `newUserRoles` is forced empty so `'UI'` or any default UI role is never auto-granted to newly authenticated external users; an invited user receives only the roles explicitly assigned on their pre-provisioned `MJ: Users` record.

Non-invite-only deployments (`inviteOnly: false`, the default) also default `requireVerifiedEmail: false` so existing Entra ID and local development deployments retain their existing behavior. Standalone `userHandling.requireVerifiedEmail: true` can be enabled independently of `inviteOnly`, and combines with per-provider `requireVerifiedEmail: true` as described in [Verified email addresses](#verified-email-addresses). When a provider is listed in `verifiedEmailOptionalProviders`, tokens that omit both `email_verified`/`xms_edov` and the `email` claim (such as Entra ID tokens carrying only `preferred_username`) continue to resolve cleanly.

### API Key Authentication

The server supports two types of API key authentication:

**User API Keys** (`X-API-Key` header, `mj_sk_*` format):
- Authenticate as a specific user
- Support expiration dates and individual revocation
- Subject to scope-based authorization
- Usage is logged for audit

**System API Key** (`x-mj-api-key` header):
- Single shared key set via `MJ_API_KEY` environment variable
- Authenticates as the system user with elevated privileges
- Used for server-to-server communication

### User Impersonation

`UserImpersonationResolver` (`src/resolvers/UserImpersonationResolver.ts`) and `src/auth/impersonationGuard.ts` provide a built-in, 6-layer fail-closed control plane that lets explicitly authorized operators temporarily inspect the application as an eligible end user (**server-enforced Read-Only `ViewAs` by default**) without signing out of their IdP session.

| GraphQL Operation | Kind | Purpose |
|---|---|---|
| `MJCanImpersonateUsers` | Query | Returns `{ CanImpersonate, CanImpersonateWithWrites, AuthorizationName, WriteAuthorizationName, DefaultTTLMinutes, MaxTTLMinutes, ResultCode, Message }` |
| `MJListImpersonatableUsers(input)` | Query | Lists eligible active non-privileged users (live DB `BypassCache: true`, failing closed on role/authorization query errors) excluding `System`, `Owner`, `protectedTargetRoles`, peer impersonators, and self |
| `MJStartUserImpersonation(input)` | Mutation | Requires an active `MJAPI` application row, revokes prior actor keys (plus a post-mint cross-replica sibling sweep), mints a narrow-scoped key (`MJ-Impersonation:v1:<RO\|RW>:<actorUUID>:<targetUUID>`, default `15` min TTL, clamped to `5..60` min, bound to `MJAPI`, `Priority=1000` `IsDeny` rules, **never `full_access`**), persists mandatory fail-closed audit log (`AUDIT_LOG_FAILED` rolls back and deletes the key), and returns `{ RawApiKey, APIKeyID, ExpiresAt, Mode, ReadOnly, TargetUser }` |
| `MJEndUserImpersonation(input)` | Mutation | Verifies a resolver-minted `User Impersonation Started` audit record, closes active impersonation WebSocket connections (`4403`), deletes `MJ: API Key Scopes` & `MJ: API Key Applications`, revokes via `APIKeyEngine.RevokeAPIKey()` (retaining the revoked `MJ: API Keys` row for forensic linkage), and logs `User Impersonation Ended` (remains operational even when `MJ_ENABLE_USER_IMPERSONATION=false` for incident response) |

**Security invariants (fail-closed):**

- **Dual-key kill switch (off by default everywhere)**: Requires **BOTH** `MJ_ENABLE_USER_IMPERSONATION=true` (`userImpersonation.enabled: true`, default `false`) **AND** an explicit `Allow` grant on **`User Impersonation`** (`0` roles granted by default).
- **Server-enforced Read-Only (`ViewAs`) by default + synchronous CRUD-only `ActAs`**: Apollo `CreateImpersonationApolloPlugin` (`didResolveOperation`), WebSocket `ValidateImpersonationWebSocketSubscribe` (`onSubscribe`, failing closed if the AST cannot be resolved) plus `RunGraphQLOperationWithImpersonationSession` wrapping WebSocket `execute` and `subscribe`, default-deny `CreateImpersonationHttpGuardMiddleware` (allowing only exact `GRAPHQL_ROOT_PATH` and `/api/v1/*` — permitting only `GET`/`HEAD`/`OPTIONS` and `POST /api/v1/views/*` in `ViewAs` while refusing `POST /api/v1/queries/run`, server extensions, `/realtime/*`, `/oauth/*`, `/magic-link/*`, and `/widget/*`), `@RefuseImpersonationSessions()` resolver guards, and request-scoped `AsyncLocalStorage` + `PreSave`/`PreDelete`/`PreRunView` DataHooks enforce read-only in `ViewAs` and refuse side-effecting `@Query` resolvers, actions, AI agents/prompts, remote operations, templates, work-queue enqueueing, and durable background job writes even in `ActAs`.
- **Anti-escalation & live target ceiling**: Hard-blocks `System`, `Owner`, inactive accounts, self, `Administrator`/`Agent Administrator`/`Developer`/`Integration` (always unioned with any custom `protectedTargetRoles` so config can only tighten, never weaken), and peer `User Impersonation` holders — checked live against the DB (`BypassCache: true`) at mint time and re-verified on every request in `context.ts` (single-lookup key validation, fail-closed on lookup failure).
- **Reserved key-label & field protection**: `MJ-Impersonation:` key labels can only be minted inside `UserImpersonationResolver`; `APIKeyResolver.CreateAPIKey` and `ImpersonationPreSaveHook` reject creating, renaming/stripping `Label`, modifying `ExpiresAt` or `UserID`, or reactivating/changing `Status` to anything other than `'Revoked'` on `MJ-Impersonation:` keys outside the server mint path (while preserving `LastUsedAt` updates and keeping standard `RevokeAPIKey` / `Status = 'Revoked'` incident-response revocation working for any authorized caller).
- **Sensitive-entity & private conversation isolation**: Blocks reading and writing API keys/scopes/applications, credentials, company integrations, MCP servers, encryption keys, OAuth caches/clients/tokens, audit logs, record changes, communication logs/preferences, users (except own `CurrentUser` bootstrap), roles, authorizations, ACL/RLS/entity/query/resource permissions, public/guest links, magic links, list invitations, and any entity with un-decryptable encrypted or secret-named fields across scopes, DataHooks, `ResolverBase`, SQL subqueries, `AdhocQueryResolver`, `QueryResolver` (failing closed on unknown or oversized queries and transitively inspecting composed query dependencies via a linear-time scanner), `DatasetResolver`, `SearchEntitiesResolver`, and `EntityRecordNameResolver`.
- **Mandatory fail-closed audit trail & actor attribution**: Captures `actorUserId`, `targetUserId`, `apiKeyId`, `mode`, `readOnly`, `ttlMinutes`, `expiresAt`, `ipAddress`, and `userAgent` (never `RawApiKey`), rate-limits and truncates `Denied` audit entries, preserves revoked key rows for forensic FK joins, and attributes `ActAs` writes in both `MJ: Record Changes` (`ChangesDescription`) and `MJ: Audit Logs` (`Details.impersonation`).
- **Multi-replica / per-process limits**: The per-actor mint serialization lock (`actorMintLocks`), the `Denied` audit sliding-window rate limiter, and the active WebSocket close registry (`CloseImpersonationWebSockets`) are **per-process** in-memory structures. Multi-replica deployments rely on the post-mint database sibling sweep (revoking keys concurrently minted on peer replicas), live/cached DB revocation checks on incoming HTTP requests and WebSocket `onSubscribe`, and the short TTL ceiling (`5..60` min).
- **API Key Header Redaction Warning**: User API keys (including impersonation keys) are accepted on **both** `X-API-Key` and `x-mj-user-api-key` HTTP headers (and `connectionParams` for `graphql-ws`). Operators configuring reverse proxies, WAFs, APM agents, or HTTP log scrubbers **must redact both `x-api-key` and `x-mj-user-api-key`** (as well as `x-mj-api-key` and `authorization`).

See the full end-to-end guide in [guides/USER_IMPERSONATION_GUIDE.md](../../guides/USER_IMPERSONATION_GUIDE.md).

### Scope-Based Authorization

API keys are subject to a two-level scope evaluation: the application ceiling (maximum allowed scopes for MJAPI, MCP Server, etc.) and the individual key's assigned scopes.

| Scope | Description |
|-------|-------------|
| `full_access` | Bypass all scope checks |
| `entity:read` | Read entity records |
| `entity:create` | Create records |
| `entity:update` | Update records |
| `entity:delete` | Delete records |
| `view:run` | Execute RunView queries |
| `agent:execute` | Execute AI agents |
| `agent:monitor` | Check agent run status |
| `action:execute` | Execute MJ Actions |
| `prompt:execute` | Execute AI prompts |
| `query:run` | Execute queries |
| `metadata:entities:read` | Read entity metadata |
| `metadata:agents:read` | Read agent metadata |
| `communication:send` | Send emails/messages |

Add scope checks to custom resolvers:

```typescript
import { ResolverBase } from '@memberjunction/server';

@Resolver()
export class MyResolver extends ResolverBase {
  @Mutation(() => MyResult)
  async myOperation(@Ctx() ctx: AppContext): Promise<MyResult> {
    // Checks scope for API key auth; no-op for JWT auth
    await this.CheckAPIKeyScopeAuthorization('my:scope', 'resource-name', ctx.userPayload);
    // Proceed with operation...
  }
}
```

Alternatively, use the standalone utility functions:

```typescript
import { CheckAPIKeyScope, RequireScope } from '@memberjunction/server';

// Standalone function
await CheckAPIKeyScope(ctx.userPayload.apiKeyId, 'view:run', ctx.userPayload.userRecord, {
  resource: 'Users',
});

// Pre-built scope checker
const requireViewRun = RequireScope('view:run');
await requireViewRun(ctx);
```

## GraphQL API

### Custom Directives

- **`@RequireSystemUser`**: Restricts a field or mutation to system-user-only access. Applied at the schema level; non-system users receive an `AuthorizationError`.
- **`@Public`**: Marks a field as publicly accessible without authentication. All other fields require an active, authenticated user by default.

### Built-in Resolvers

The server includes resolvers for the following domains:

| Resolver | Operations |
|----------|------------|
| `EntityResolver` | Generic single-record lookup (`GetEntityRecord(EntityName, PrimaryKey)`) and schema-filtered entity metadata (`EntitiesBySchemas`). Per-entity mutations (`Create*` / `Update*` / `Delete*`) remain on generated resolvers; legacy per-entity read queries (`All<E>s`, `Find<E>ByID`, `Run<E>View*`) are no longer emitted — use `RunView*` / `RunViews` / `GetEntityRecord`. |
| `RunViewResolver` | RunView by ID, name, or dynamic entity (`RunViewByID`, `RunViewByName`, `RunDynamicView`, `RunViews`, `RunViewsWithCacheCheck`). Supports opt-in compact columnar wire encoding (`WireFormat: "columnar"` → `Columns`, `PrimaryKeyColumnIndices`, `RowsJSON`) alongside legacy `Results` (`Data: JSONstring`), plus optional `AfterKey: CompositeKeyInputType` for keyset pagination — see [KEYSET_PAGINATION_GUIDE.md](../../guides/KEYSET_PAGINATION_GUIDE.md). |
| `RunAIPromptResolver` | Execute AI prompts, simple prompts, text embeddings |
| `RunAIAgentResolver` | Execute AI agents with session and streaming support |
| `ActionResolver` | Execute MJ Actions |
| `QueryResolver` | Execute and create saved queries |
| `AdhocQueryResolver` | Execute ad-hoc SQL queries (SELECT/WITH only, read-only connection) |
| `ReportResolver` | Run and manage reports |
| `DatasetResolver` | Dataset operations (`GetDatasetByName`, `GetDatasetItemsByCode` for warm-stale item delta sync, `GetDatasetStatusByName`, `GetMultipleDatasetStatusByName`) |
| `UserViewResolver` | User view management |
| `UserResolver` | User profile operations |
| `UserImpersonationResolver` | Authorization-gated temporary user impersonation (`MJCanImpersonateUsers`, `MJListImpersonatableUsers`, `MJStartUserImpersonation`, `MJEndUserImpersonation`) — see [User Impersonation](#user-impersonation) and [USER_IMPERSONATION_GUIDE.md](../../guides/USER_IMPERSONATION_GUIDE.md) |
| `UserFavoriteResolver` | Favorite record management |
| `MergeRecordsResolver` | `MergeRecords` mutation (requires `AllowRecordMerge` on the entity; API keys need the `entity:merge` scope), plus `GetEntityDependencies` / `GetRecordDependencies` queries. See the [Duplicate Management Guide](../../guides/DUPLICATE_MANAGEMENT_GUIDE.md). |
| `SyncDataResolver` / `SyncRolesUsersResolver` | Data synchronization |
| `FileResolver` / `FileCategoryResolver` | File and category management |
| `EntityCommunicationsResolver` | Entity-level communications |
| `EntityRecordNameResolver` | Record name resolution |
| `TransactionGroupResolver` | Transaction group management |
| `ComponentRegistryResolver` | Component registry queries |
| `MCPResolver` | MCP server operations |
| `APIKeyResolver` | API key management |
| `SqlLoggingConfigResolver` | SQL logging session management |
| `TelemetryResolver` | Server telemetry queries |
| `ColorResolver` | Color palette operations |
| `InfoResolver` | Server info queries |
| `PotentialDuplicateRecordResolver` | `GetRecordDuplicates` query: starts a list-based duplicate detection run (asynchronous; returns `Inprogress`) |
| `DuplicateEntryCheckResolver` | `CheckDuplicateEntry` mutation: the entry-time duplicate check for a new record's values (API keys need `view:run` and `prompt:execute`) |
| `RunTestResolver` | Test execution |
| `RunTemplateResolver` | Template execution |
| `TaskResolver` | Task orchestration |
| `HumanHandoffResolver` | Human handoff console surface (`MyHandoffOffers`, `AcceptHandoffOffer`, `DeclineHandoffOffer`, `HandoffOfferChanges` subscription) with optional non-duplicative `HandoffContext` (`EscalationTrigger`, `Verified`, `PersonID`, `OrganizationID`, `ConversationID`) validated against raw transcript arrays |

### Transaction Management

GraphQL mutations are automatically wrapped in transactions through the per-request provider:

```graphql
mutation {
  CreateUser(input: { FirstName: "John", LastName: "Doe" }) { ID }
  CreateUserRole(input: { UserID: "...", RoleID: "..." }) { ID }
}
# Both operations execute within the same provider's transaction scope.
# Success: both committed together. Error: both rolled back.
```

### Performance, Compression, Server-Timing & Telemetry Broadcast Exclusions

- **Negotiated Brotli (`br`) + gzip + HTTP `ETag` / `304`**: `CreateCompressionAndEtagMiddleware()` serves Brotli (quality 4, with gzip-6 fallback) for JSON/text responses ≥ 1 KB, caches pre-compressed `Buffer`s in a 32 MB bounded LRU keyed by content hash, emits weak `ETag` headers with `If-None-Match` → `304 Not Modified` short-circuiting on 200 JSON responses, and passes SSE (`text/event-stream`) and binary streams through untouched.
- **`Server-Timing` Response Header**: Every HTTP request runs inside `RunWithServerTiming` (`AsyncLocalStorage`), exposing `Server-Timing` (`auth`, `rls`, `sql`, `serialize`, `total`) via CORS `exposedHeaders` and providing strictly user-keyed per-request memoization for `ArtifactPermissionEngine`.
- **Root-Only Directive Wrapping**: `ApplyBuiltInDirectivesTransformer` scopes default authentication checks to `MapperKind.ROOT_FIELD` and only wraps non-root `@ObjectType()` fields explicitly annotated with `@RequireSystemUser`, avoiding thousands of per-column resolver closures.
- **Default Telemetry `broadcast.excludedEntities` & Downstream Extensibility**:
  - `cacheSettings.broadcast.excludedEntities` defaults to `DEFAULT_BROADCAST_EXCLUDED_ENTITIES` (`MJ: Audit Logs`, `MJ: Record Changes`, `MJ: Error Logs`, `MJ: User Record Logs`, `MJ: AI Agent Run Steps`, `MJ: AI Prompt Runs`, `MJ: Work Queue Messages`, `MJ: Work Queue Deliveries`) to prevent high-churn telemetry writes from flooding Redis Pub/Sub or evicting the browser catch-up ring buffer.
  - Hosts can extend the defaults in `mj.config.cjs` without copy-pasting them by setting `cacheSettings.broadcast.additionalExcludedEntities: ['Custom: High Churn Log']` (unioned with `excludedEntities`).
  - Downstream Open App server packages can register their own telemetry entities programmatically at startup via `RegisterBroadcastExcludedEntities(['MyApp: Sync Events'])` exported from `@memberjunction/server`.

#### Keeping the user cache current

The user cache reloads the users an MJ write names, on this server and (through the shared cache) on its peers. Two `cacheSettings` keys in `mj.config.cjs` cover what those notices cannot:

- `cacheSettings.userCacheCheckIntervalSeconds` (default 300; `0` disables): how often the cache compares the user and user-role row counts and newest update times, plus the role definitions', with the database, and reloads what changed. It runs only when peers share the cache or `MJ: Users`, `MJ: User Roles` or `MJ: Roles` declares `TrustServerCacheCompletely = false`, so a single trusted server issues no query. `0` also turns off the periodic full reload below, which runs only where this check is scheduled.
- `cacheSettings.userCacheReconcileIntervalSeconds` (default 21600, six hours; `0` disables): on one of those checks, the cache reloads every user once this long after its last full reload, plus a random offset of up to one check interval per server. It bounds how long a change made outside MJ that no check can name (raw SQL committed beyond the check's lookback) stays cached. Each run costs one full read per server (13–21 s at 341k users).

A renamed or deleted role reloads every user, since each cached role assignment carries the role's name.

#### Reusing protected view results

For repeated columnar responses, MJAPI can reuse the JSON tuple string when the **same frozen result array** reaches the serializer again. Field protection runs first on every read. The second read checks eligibility and the third can reuse the encoding. A different projection, refreshed array or new mapping will miss. The server always recomputes primary key positions and returns a fresh column list. It checks timestamps on each hit because JavaScript dates can change even when frozen. Binary, sparse, accessor-backed and nested values take the ordinary encoding path.

Set `cacheSettings.columnarMemoMB` in `mj.config.cjs` to adjust the estimated payload allowance per process (default 8 MiB). Set it to `0` and restart to disable reuse. The allowance covers raw and mapped columnar bodies, converted dates and numbers, and the legacy `Data` strings described below. A weak key releases the entry with its source array. New admissions can rotate the memo. An encoded body that would evict its own normalized source is skipped. This is a payload estimate. Measure actual process memory separately, including the underlying data and compression caches.

Set `cacheSettings.metadataDatasetMemoMB` in `mj.config.cjs` to adjust the per-process allowance for retained `MJ_Metadata` dataset response bodies (default 256 MiB). It holds up to one serialized `Results` string per `(backend, request shape, wire format)` slot, charged at `Results.length * 2` bytes (the UTF-16 upper bound); on a core MJ database of 553 entities, all four bodies total 180.82 MiB under that bound (unfiltered JSON 62.60 MiB, unfiltered columnar 29.89 MiB, canonical JSON 60.30 MiB, canonical columnar 28.02 MiB; about 40% below the default). A body that does not fit alongside the other slots is served without being retained, and `0` disables retention while still coalescing concurrent in-flight builds.

For ordinary row responses, eligible views reuse only mapped JSON strings. Each call rebuilds the wrappers, current entity ID and primary keys. The original mapping path remains in use for custom result hooks, ambiguous key mappings and unsafe cells. When Redis supplies ISO timestamps, normalization can require one additional admission read.

#### Tuning large response compression

Large Brotli and gzip cache misses use Node's asynchronous zlib workers. Cache hits, conditional 304s and small responses stay on the immediate path. The queue groups identical JSON bytes by their computed digest and encoding. A validator supplied by a route is still honored for conditional requests. Two routes that happen to use the same validator cannot substitute their compressed bodies for each other.

The optional `responseCompression` section of `mj.config.cjs` controls each API process independently. The defaults below leave room in Node's default worker pool for other tasks.

```js
module.exports = {
  responseCompression: {
    asyncMinBytes: 128 * 1024,
    maxConcurrent: 2,
    maxPendingBytes: 16 * 1024 * 1024,
  },
}
```

- `asyncMinBytes` is the size of the uncompressed response at which to start offloading work. It does not change the 1 KiB threshold for compression itself.
- `maxConcurrent` limits active asynchronous jobs, including overflow streams. Set it to zero to restore synchronous compression at the usual quality.
- `maxPendingBytes` counts distinct input bytes reserved by buffered jobs. Subscribers to the same job share one reservation. Each response completes in the original caller’s async context. For buffered responses the `compress` entry in `Server-Timing` includes time in the queue.
- If a distinct body cannot fit and a worker is free, the middleware streams compressed output without a fixed content length or a cache entry. When the workers and byte budget are both saturated, Brotli and gzip use synchronous level 1 to avoid adding an unbounded backlog. This can still delay requests and increase wire bytes.
- The byte budget excludes streams, request objects, native codec memory, socket buffers and the separate 32 MiB cache of compressed responses. An overflow stream holds its input until the encoder consumes it. Size the worker count and request limits accordingly.

Measure small and large request latency separately at a fixed arrival rate. Track event-loop delay, worker CPU, resident memory, compressed bytes and SQL pool wait. A saturated worker pool can increase the time to finish large responses. Each additional API process has its own queues and caches even when the deployment uses Redis. Streaming drivers flush file headers before piping, and byte ranges bypass compression.

### WebSocket Subscriptions

Real-time updates are supported via WebSocket at the same path as the GraphQL endpoint:

```typescript
// Server-side: already configured
const webSocketServer = new WebSocketServer({
  server: httpServer,
  path: graphqlRootPath,
});
```

### ResolverBase

All built-in resolvers extend `ResolverBase`, which provides:

| Method | Description |
|--------|-------------|
| `CreateRecord()` | Create entity with before/after hooks |
| `UpdateRecord()` | Update with optimistic concurrency detection |
| `DeleteRecord()` | Delete with before/after hooks |
| `RunViewByIDGeneric()` | Execute a saved view by ID |
| `RunViewByNameGeneric()` | Execute a saved view by name |
| `RunDynamicViewGeneric()` | Execute an ad-hoc view on an entity |
| `RunViewsGeneric()` | Batch-execute multiple views |
| `RunViewGenericInternal()` | Shared internal: extracts and forwards all RunView params including `AfterKey` (keyset pagination — see [KEYSET_PAGINATION_GUIDE.md](../../guides/KEYSET_PAGINATION_GUIDE.md)) |
| `CheckUserReadPermissions()` | Validate entity-level read access |
| `CheckAPIKeyScopeAuthorization()` | Validate API key scope |
| `MapFieldNamesToCodeNames()` | Map field names for GraphQL transport |
| `FilterEncryptedFieldsForAPI()` | Handle encryption policy for API responses |
| `EmitCloudEvent()` | Emit CloudEvents for entity lifecycle |
| `ListenForEntityMessages()` | Subscribe to entity event messages |
| `BeforeCreate()` / `AfterCreate()` | Lifecycle hooks for create |
| `BeforeUpdate()` / `AfterUpdate()` | Lifecycle hooks for update |
| `BeforeDelete()` / `AfterDelete()` | Lifecycle hooks for delete |

`UpdateRecord()` supports both full-record and **delta-only** `Update<Type>Input` mutations (where `GraphQLDataProvider.Save()` sends only primary keys and dirty writable fields in `input` and `input.OldValues___`). When `hasCompleteOldValues()` detects a partial `OldValues___` delta, `MustLoadTruthFromDatabase()` ensures `InnerLoad` populates the full baseline row from the database before `TestAndSetClientOldValuesToDBValues()` checks dirty fields for concurrent modifications and applies `entityObject.SetMany(clientNewValues)`.

## REST API

In addition to GraphQL, MJServer provides a REST API at `/api/v1/`. By default it is disabled and can be enabled via configuration.

For comprehensive REST API documentation including endpoints, security configuration, wildcard filtering, and examples, see [REST_API.md](./REST_API.md).

Key endpoints:

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/v1/entities/:entityName` | GET | List entity records |
| `/api/v1/entities/:entityName` | POST | Create a record |
| `/api/v1/entities/:entityName/:id` | GET | Get a record by ID |
| `/api/v1/entities/:entityName/:id` | PUT | Update a record |
| `/api/v1/entities/:entityName/:id` | DELETE | Delete a record |
| `/api/v1/views/:entityName` | POST | Run a view |
| `/api/v1/views/batch` | POST | Batch view execution |
| `/api/v1/metadata/entities` | GET | List entity metadata |
| `/api/v1/users/current` | GET | Get current user |

## Communications

MJServer hosts the server side of [Communications](../../guides/COMMUNICATIONS_GUIDE.md): the public
routes recipients and providers call, the work-queue handlers that send and that process delivery events, the
startup wiring that connects the Communication engine to the work queue, and the admin operations.

### Public `/comms` routes

`MountPublicCoreRoutes()` (`src/coreRoutes.ts`) also mounts the signed LiveKit webhook router (`CreateLiveKitWebhookRouter()` from `src/rest/LiveKitWebhookHandler.ts`) at `ApiRoute('/livekit/webhook')` (with `/livekit` reserved in `serverExtensionReservedRoots.ts`). It validates raw-body HMAC/JWT signatures (`401` on invalid signature, `400` on parsed non-raw body), acknowledges `200 OK` immediately, and dispatches `egress_ended` idempotently into `RegisterMeetingRecordingFile`.

In `RealtimeBridgeResolver`, `StopLiveKitAgentRoomSession` enforces `RoomAuthorizationService.Instance.AuthorizeRoomAccess` across every MJAPI instance (looking up durable `MJ: AI Agent Session Bridges` rows when not held locally, failing closed if missing, evicting the bot via `RoomServiceClient.removeParticipant`, and updating `LiveKitRoomRegistry`), while `GetLiveKitRoomTurnState` is deprecated for in-room viewers in favor of native `mj.turn` participant attribute updates with `LiveKitRoomRegistry` cross-instance fallback.

### Communications routes

`MountPublicCoreRoutes()` (`src/coreRoutes.ts`) mounts the router from `CreateCommsWebhookHandler()` at
`ApiRoute('/comms')`, ahead of the authentication middleware, so the routes sit under `MJAPI_BASE_PATH` like
every other core route. `/comms` is a reserved root for server extensions. No route requires a signed-in user;
each verifies its own capability.

| Route | Capability | Behavior |
|-------|------------|----------|
| `POST /comms/webhooks/:provider[/:credentialId]` | Pluggable provider webhook router (`CommsWebhookRouter` mounted under `ApiRoute('/comms/webhooks')`). Sets `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`, strips prototype-pollution header/query keys, and passes proxy-aware `RequestUrl` and `Method` (customizable via `ResolveRequestUrl`) to dynamic `BaseCommunicationProvider.ParseNotification()` providers for URL-signed schemes such as Twilio. Built-in `sendgrid` adapter verifies ECDSA signature over raw body + 10-minute replay window; additional adapters register via `CommsWebhookRouterOptions.Providers` or dynamic provider discovery. Dynamic handshakes fail closed on `!Success` or `SignatureValid === false`, allow pre-auth challenges only for providers declaring `GetSubscriptionCapabilities()?.RequiresEndpointValidation === true` with empty notifications, bound response bodies to 4,096 bytes, and forbid HTML content types. Dynamic `:credentialId` routes verify the credential belongs to the matched provider (`DefaultCredentialID` or `CredentialType`) and resolve strictly by credential ID before decryption | Publishes normalized events to `comms.activity`; `202`, or `401` / `400` / `404` / `503` |
| `GET /comms/open/:token.gif?sig=` | HMAC-SHA256 of `token:open` under `MJ_COMMS_HMAC_SECRET`; without a valid `sig`, the tracking token of an existing log | Records `Opened` through the in-memory buffer; always returns a 1x1 GIF |
| `GET /comms/click/:token?u=&sig=` | HMAC-SHA256 of `token:u` under `MJ_COMMS_HMAC_SECRET` | Records `Clicked` through the in-memory buffer; `302` to `u`, or `400` when the signature fails |
| `POST /comms/unsubscribe[/:token]` | Unsubscribe token of an existing log | RFC 8058 one-click target; publishes `Unsubscribed` |
| `GET /comms/unsubscribe[/:token]` | Unsubscribe token | `302` to the sender's `PreferenceCenterURL`, else to `/comms/preferences/:token` |
| `GET /comms/preferences/:token` | Unsubscribe token | Preference center page; JSON when `Accept: application/json` |
| `POST /comms/preferences/:token` | Unsubscribe token | Saves `{ Preferences: [{ PreferenceID, State }] }` or `{ UnsubscribeAll: true }` |
| `GET` / `POST /comms/confirm/:token` | Confirmation token of a principal preference | `GET` renders a confirm button; `POST` confirms the double opt-in |
| `GET /comms/preferences-element.js` | none | The preference center element bundle, or `404` |

Tokens are UUID v4 values stored on `MJ: Communication Logs`. An unsubscribe request whose token matches no log
is rejected before anything is queued. That check runs even when a host supplies its own `PublishActivity`; only
`VerifyToken` replaces it.

Open and click hits are different: they are accepted on their signature alone, with no database read, held in
an in-memory buffer (`CommsTrackingEventBuffer`) and published to `comms.activity` in batches, one second later
or when 500 are waiting. The `comms.activity` worker drops a hit whose token matches no log. A hit still in the
buffer when the process dies is lost, and a batch the queue refuses is dropped; a graceful shutdown publishes
what is held. An open pixel with no valid `sig` (mail sent before pixels were signed, or with no secret configured) is
still checked against the logs first. `CreateCommsWebhookHandler` takes `TrackingBuffer` (`FlushIntervalMs`,
`MaxBatchSize`, `MaxBufferedEvents`) to tune the buffer, or `TrackingEventBuffer` to supply one.

HTML pages are served with a per-response CSP nonce,
`frame-ancestors 'none'` and `Referrer-Policy: no-referrer`, and every `/comms` response except the element
bundle carries `Cache-Control: no-store`, error responses included.

The webhook route checks the signature and timestamp headers and the replay window before it reads any key, so
an unsigned or stale request never decrypts a credential or writes a credential-access audit row. A credential's
verification key is then cached in memory for five minutes, shared with the `comms.activity` worker; after
rotating a key, call `ClearSendGridWebhookKeyCache()` (or wait five minutes).

Preference-center saves are atomic: the Unsubscribe All suppression, every topic choice and every consent-audit
row commit in one transaction, or none do. A confirmation link works once and for seven days after the pending
opt-in was recorded (`CONFIRMATION_TOKEN_TTL_MS`); an expired link answers `410` and changes nothing.

> **`GET /comms/unsubscribe/:token` hands the token to an outside host.** When the message's sender has a
> `PreferenceCenterURL`, the route redirects there with `?token=<UnsubscribeToken>` appended. That token is a
> standing capability: whoever holds it can read and change that recipient's preferences through
> `/comms/preferences/:token` for as long as the log exists. Set `PreferenceCenterURL` only to a host you
> trust with that, over HTTPS, and make sure it does not log or forward query strings.

The links placed in outgoing messages are built from `ApiRoute('/comms', { absolute: true })`, so
`MJAPI_PUBLIC_URL` must be the address recipients can reach. See
[`packages/MJAPI/CLAUDE.md`](../MJAPI/CLAUDE.md) for how the public URL and base path are set.

A host that builds its own Express app can mount the router itself:

```typescript
import { ApiRoute, CreateCommsWebhookHandler } from '@memberjunction/server';

app.use(ApiRoute('/comms'), CreateCommsWebhookHandler({
    HmacSecret: () => process.env.MJ_COMMS_HMAC_SECRET,
    PreferenceElementSrc: 'https://cdn.example.org/mj/preferences-element.js',
}));
```

`CommsWebhookHandlerOptions` also lets a host replace how the webhook key is resolved, how activity is
published, how tokens are verified and how preference data is loaded and saved; each has TSDoc. To mount
only the pluggable provider webhook router independently (always under `ApiRoute('/comms/webhooks')`), use
`MountCommsWebhookRouter(app, options)` or `new CommsWebhookRouter(options).Mount(app)`; when `ResolveWebhookKey`
or `PublishActivity` is omitted, standalone mounts default to the shared cached `CredentialEngine` SendGrid
verification-key resolver and `WorkQueueEngine` (`comms.activity`) publisher. Both dynamic provider `:credentialId`
lookups and SendGrid `:credentialId` verification-key lookups reject deactivated (`IsActive = false`) credentials
with `401` and resolve secrets strictly by exact `credentialId` rather than by credential name. Mount `/comms`
before any global body parser so webhook signature verification reads exact wire bytes (or preserve the raw
payload on `req.rawBody` via the body parser's `verify` hook). Consent bridge notifications triggered by
`POST /comms/preferences/:token` and `POST /comms/confirm/:token` run asynchronously after the HTTP response
finishes via `NotifyConsentBridgesBatch`.

### Work-queue handlers

`src/services/CommsWorkQueueHandlers.ts` registers three `BaseWorkHandler`s. Their topics and subscriptions
are seeded from `metadata/work-queue-topics` and `metadata/work-queue-subscriptions`.

| Handler key / topic | Class | Work |
|---------------------|-------|------|
| `comms.dispatch` | `CommsDispatchWorkHandler` | One chunk of a large `CommunicationEngine.Send()` |
| `comms.render` | `CommsRenderWorkHandler` | One batch of a templated send (`TemplatedCommunicationService.HandleRenderBatch()`) |
| `comms.activity` | `CommsActivityWorkHandler` | A provider webhook batch, or one open, click or unsubscribe; applied with `CommsActivityWorker.ProcessActivityBatch()` |

A handler returns `Retry` when the send cannot start or any activity event fails, and `DeadLetter` for a
payload missing its required fields. The seeded subscriptions allow 5 attempts with a 120-second lease.
Activity processing is safe to retry for events that carry a provider event ID.

Webhook batches larger than about 180 KB are split at ingress into several `comms.activity` items; the signature
is verified on the whole body before splitting. Smaller batches are queued as received and their signature is
verified again by the worker.

At startup, on every instance, `ConfigureCommsWorkQueue()` points the Communication engine at the public
`/comms` URL, hands it `MJ_COMMS_HMAC_SECRET`, gives it and `TemplatedCommunicationService` a publisher onto
`WorkQueueEngine` when `workQueue.enabled` is true, and starts the scheduled sweep that sends deferred and
scheduled messages. The handlers themselves run only where the work-queue host runs: instances whose server
role is `all` or `worker` (see `MJ_SERVER_ROLE`).

### Admin operations

Six [Remote Operations](../../guides/REMOTE_OPERATIONS_GUIDE.md) in `src/operations/CommsAdminOperations.ts`
back the Communications admin dashboard:

| Operation key | Input | Output |
|---------------|-------|--------|
| `Communications.SimulateComplianceGate` | `CommsSimulateComplianceGateInput` | `CommsSimulateComplianceGateOutput` (`ResultJSON` is the full gate result) |
| `Communications.CreateSendingDomain` | `CommsSendingDomainInput` | `CommsSendingDomainAuthOutput` (`DNSRecordsJSON`) |
| `Communications.VerifySendingDomain` | `CommsSendingDomainInput` | `CommsSendingDomainAuthOutput` |
| `Communications.DeleteSendingDomain` | `CommsSendingDomainInput` | `CommsAdminMutationOutput` |
| `Communications.ReinstateSendingDomain` | `CommsSendingDomainInput` | `CommsSendingDomainAuthOutput` |
| `Communications.RevokeSuppression` | `CommsRevokeSuppressionInput` | `CommsAdminMutationOutput` (`WarningMessage` when the provider-side suppression could not be cleared) |
| `Communications.BlockEndpoint` | `CommsBlockEndpointInput` | `CommsBlockEndpointOutput` |

Every operation requires the caller to be an Owner or to hold the `Communications: Admin` authorization
(seeded, granted to the `Developer` role). Anyone else receives `FORBIDDEN`.

### Configuration

| Setting | Default | Purpose |
|---------|---------|---------|
| `MJ_COMMS_HMAC_SECRET` (env) | none | Signs click-tracking links and open pixels, and verifies `/comms/click` and `/comms/open`. A secret: generate with `openssl rand -hex 32`, set the same value on every instance, never commit it. Unset, click tracking is off and open pixels are unsigned. Rotating it breaks the click links in mail already sent and stops opens of that mail being recorded. |
| `COMMUNICATION_VENDOR_WEBHOOK_KEY__SENDGRID` (env) | none | Public key that verifies SendGrid Event Webhook posts to `/comms/webhooks/sendgrid`. Unset, the route answers `401`. With `/comms/webhooks/sendgrid/:credentialId` the key comes from that `MJ: Credentials` row's `webhookVerificationKey` value instead. |
| `MJ_COMMS_PREFERENCE_ELEMENT_SRC` (env) | none | URL of the preference center element bundle. Unset, MJServer serves the bundle from the installed `@memberjunction/ng-communications` at `/comms/preferences-element.js`, or the built-in page when the bundle is not built. |
| `MJAPI_PUBLIC_URL`, `MJAPI_BASE_PATH` (env) | host and port | Base of every link in an outgoing message. |
| `workQueue.enabled` (`mj.config.cjs`) | `true` | Enables the queue publisher and the handlers. When `false`, sends run inline regardless of size. |
| `rateLimiting.routes.commsWebhooks` | `{ enabled: true, windowMs: 60000, maxRequests: 1200 }` | Per-IP limit on `POST /comms/webhooks/*` |
| `rateLimiting.routes.commsTracking` | `{ enabled: true, windowMs: 60000, maxRequests: 1200 }` | Per-IP limit on `/comms/open/*` and `/comms/click/*` |
| `rateLimiting.routes.commsUnsubscribe` | `{ enabled: true, windowMs: 60000, maxRequests: 300 }` | Per-IP limit on `/comms/unsubscribe*`, `/comms/preferences/*`, `/comms/confirm/*` |
| `rateLimiting.routes.comms` | none | Fallback for the three groups above, field by field: a field a group sets wins, then a field set here, then the group's default |

The per-route limiters apply even when the global `rateLimiting.enabled` switch is off. Starting in 6.3, `rateLimiting.enabled` defaults to `true` and turns on three limiters:

| Limiter | Default | Counted per | When |
|---|---|---|---|
| `rateLimiting.global` | `1200` requests / 60 s | client IP | Every request, GraphQL included, before sign-in. `/healthcheck` and requests with the system API key (`x-mj-api-key`) are not counted. |
| `rateLimiting.graphql` | `600` requests / 60 s | signed-in user (the verified user ID) | GraphQL requests, after sign-in. Users who share an IP each have their own allowance. The anonymous guest-meeting operations are counted per client IP; the system API key is not counted. |
| `rateLimiting.auth` | `15` failed attempts / 15 min | client IP | Failed `POST` requests to the credential-exchange endpoints (`/auth/dev-login`, `/auth/magic-link*`, `/magic-link/redeem*`, `/oauth/token`). `GET /auth/login-screen` and `GET /auth/providers` are not counted. |

CORS preflight (`OPTIONS`) requests are not counted. A request over a limit receives `HTTP 429 Too Many Requests` with standard `RateLimit-*` headers and the `rateLimiting.global.message` body (`Too many requests, please try again later`); the response carries the CORS headers from the `cors` settings, so a browser on another origin can read it. Set `rateLimiting: { enabled: false }` to turn the three limiters off.

`rateLimiting.trustProxy` is passed to Express's [`trust proxy`](https://expressjs.com/en/guide/behind-proxies.html) setting, and applies whether or not the limiters are on. Behind a reverse proxy or load balancer, every request otherwise appears to come from the proxy's address, and all clients share one per-IP allowance. Set it to the number of proxies in front of MJAPI (`1` for a single load balancer), to Express's list of trusted addresses or subnets (`'loopback'`, `'10.0.0.0/8'`), or to `true` to trust every hop — only when MJAPI can be reached through the proxy alone, because a client connecting directly can then choose its own `X-Forwarded-For`. Leave it unset when clients connect to MJAPI directly.

For SQL Server TLS, `DB_TRUST_SERVER_CERTIFICATE` / `dbTrustServerCertificate` now parses strictly (`"false"`, `"0"`, `"no"`, `"off"`, `'N'` all resolve to `false` / `'N'`). When unset on SQL Server in 6.3, it defaults to `'Y'` with a startup warning for backwards compatibility and will flip to `false` (`'N'`) in MJ v7. A request over the
limit receives `429`.

## SQL Logging

The server includes a runtime SQL logging system for debugging and migration generation. Requires `Owner`-level user privileges.

```graphql
# Start a logging session
mutation {
  startSqlLogging(input: {
    fileName: "debug-session.sql"
    filterToCurrentUser: true
    options: {
      sessionName: "Debug Session"
      prettyPrint: true
      statementTypes: "both"
      formatAsMigration: false
    }
  }) {
    id
    filePath
    sessionName
  }
}

# Query active sessions
query {
  activeSqlLoggingSessions {
    id
    sessionName
    statementCount
  }
}

# Stop a session
mutation {
  stopSqlLogging(sessionId: "session-id")
}
```

Configuration in `mj.config.cjs`:

```javascript
sqlLogging: {
  enabled: true,
  allowedLogDirectory: './logs/sql',
  maxActiveSessions: 5,
  sessionTimeout: 3600000,
  autoCleanupEmptyFiles: true,
  defaultOptions: {
    formatAsMigration: false,
    statementTypes: 'both',  // 'queries' | 'mutations' | 'both'
    prettyPrint: true,
    logRecordChangeMetadata: false,
  },
}
```

## Scheduled Jobs

MJServer integrates with the `@memberjunction/scheduling-engine` to execute scheduled jobs defined in MemberJunction metadata.

```mermaid
flowchart LR
    subgraph Config["Configuration"]
        CFG[mj.config.cjs]
    end

    subgraph Service["ScheduledJobsService"]
        INIT[Initialize]
        POLL[Start Polling]
        STOP[Stop Polling]
    end

    subgraph Engine["SchedulingEngine"]
        JOBS[Active Jobs]
        EXEC[Job Execution]
        LOCK[Lock Management]
    end

    CFG --> INIT
    INIT --> POLL
    POLL --> JOBS
    JOBS --> EXEC
    EXEC --> LOCK

    style Config fill:#b8762f,stroke:#8a5722,color:#fff
    style Service fill:#2d6a9f,stroke:#1a4971,color:#fff
    style Engine fill:#2d8659,stroke:#1a5c3a,color:#fff
```

Configuration:

```javascript
scheduledJobs: {
  enabled: true,
  systemUserEmail: 'system@example.com',
  maxConcurrentJobs: 5,
  defaultLockTimeout: 600000,    // 10 minutes
  staleLockCleanupInterval: 300000, // 5 minutes
  routineIndexRefreshMinutes: 60,   // longest idle sleep; re-read of the routine index without Redis
  missingDriverGraceMinutes: 360,   // how long a due job waits for a server that has its driver before one failed run is recorded
  jobReconcileIntervalMs: 300000,   // 5 minutes; shortest time between fallback DB checks, made when the scheduler wakes (0 disables)
}
```

The service starts automatically during server initialization and shuts down gracefully on SIGTERM/SIGINT.

### Event-loop stall monitor

MJAPI samples its event-loop delay. A sampling window whose worst delay reaches `warnThresholdMs` logs one warning naming the lag, the heap, and the agent runs and scheduled jobs running in the process, and `/healthcheck` returns the latest window's `eventLoopLagMs`:

```javascript
eventLoopMonitor: {
  enabled: true,          // default
  warnThresholdMs: 1000,  // default
  sampleIntervalMs: 5000, // default
}
```

## Idle databases (serverless SQL auto-pause)

MJAPI runs several background loops that query the database on a timer, and keeps `connectionPool.min` connections open, even when nobody is using it. That stops a serverless database (Azure SQL serverless, Aurora Serverless, Neon) from pausing. Every loop has a switch; turned off together, an idle MJAPI sends no periodic queries.

**→ [Serverless Database Auto-Pause Guide](../../guides/SERVERLESS_DATABASE_AUTO_PAUSE_GUIDE.md)** has the copy-paste settings, every loop with its default, its switch and what turning it off costs, the orphaned-agent-run trade-off, and how to check from the database side that MJAPI is quiet.

## AI Integration

### AI Prompt Execution

```graphql
mutation {
  RunAIPrompt(input: {
    PromptName: "Summarize Content"
    ModelID: "model-guid"
    Temperature: 0.7
    Messages: [{ role: "user", content: "Summarize this article..." }]
  }) {
    Success
    Result
    TokenUsage { InputTokens OutputTokens }
  }
}
```

### Simple Prompt Execution

```graphql
mutation {
  ExecuteSimplePrompt(input: {
    SystemPrompt: "You are a helpful assistant."
    UserMessage: "What is MemberJunction?"
    ModelPowerLevel: "Standard"
  }) {
    Success
    Result
  }
}
```

### Text Embeddings

```graphql
mutation {
  EmbedText(input: {
    Texts: ["Hello world", "MemberJunction framework"]
    ModelSize: "small"
  }) {
    Success
    Embeddings
    Dimensions
    Model
  }
}
```

### AI Agent Execution

```graphql
mutation {
  RunAIAgent(input: {
    AgentID: "agent-guid"
    SessionID: "session-guid"
    UserMessage: "Find all active users"
  }) {
    Success
    Result
    SessionID
  }
}
```

All AI operations have system-user variants (e.g., `RunAIPromptSystemUser`) that use the `@RequireSystemUser` directive for server-to-server operations.

### Decision-model modes

Some closed-set calls MJServer makes can be answered by a decision model instead of a chat prompt (`RunDecisionUse` in `@memberjunction/ai-prompts`). Each has a mode: `Prompt` (the existing path only), `Shadow` (the existing path answers; the decision runs beside it, and its prompt run, named `Shadow: <use>`, records whether the two agreed) or `Decision` (the decision answers; the existing path runs when it fails, cannot be asked, or is unsure). Values are case-insensitive; anything else reads as the use's default.

| Use | Setting | Env var | Default | Why that default |
|---|---|---|---|---|
| `feedback-classifier`: `ClassifyFeedback`'s category and severity | `feedbackSettings.decisionMode` | `MJ_FEEDBACK_DECISION_MODE` | `Decision` | Two Choice questions; the most likely option needs no calibration. The chat-completion classifier is the fallback. |
| `restricted-field-classifier`: the semantic stage of the anchored-comment field-security check | `decisions.restrictedFieldClassifier` | `MJ_RESTRICTED_FIELD_CLASSIFIER_DECISION_MODE` | `Shadow` | One Likelihood per restricted field, flagged at a calibrated 0.2. No calibration is fitted yet; the shadow runs are its data. |
| `tag-match`: a tag keyword in `TagEngine`'s suggestion band, just under the match threshold | `decisions.tagMatch` | `MJ_TAG_MATCH_DECISION_MODE` | `Shadow` | One Likelihood ("same concept?"); the tag is applied at a calibrated 0.8, otherwise the keyword is queued for review as before. No calibration is fitted yet. |

```javascript
// mj.config.cjs
module.exports = {
  feedbackSettings: { decisionMode: 'Decision' },
  decisions: { restrictedFieldClassifier: 'Shadow', tagMatch: 'Shadow' },
};
```

Each decision runs as the requesting user, through the `Default Decision` prompt.

The `RunDecision` mutation asks `Default Decision` (Gemini Decision 2 first) when the caller names no prompt. The chat client's conversation routing names `Calibrated Decision` (Jev, then LLM Decision), because it acts on a fitted calibration.

## API Reference

### Core Exports

#### Server Functions

| Export | Description |
|--------|-------------|
| `serve(resolverPaths, app?, options?)` | Main server initialization function |
| `createApp()` | Creates a new Express application instance |
| `CreateCommsWebhookHandler(options?)` | Express router for the public Communications `/comms` routes — see [Communications](#communications) |

#### Types

| Export | Description |
|--------|-------------|
| `AppContext` | GraphQL resolver context type |
| `UserPayload` | Authenticated user payload |
| `DataSourceInfo` | Database connection descriptor |
| `ProviderInfo` | Per-request provider descriptor |
| `MJServerOptions` | Options for `serve()` |
| `ConfigInfo` | Full server configuration type |
| `MJServerEvent` | Server lifecycle event type |

#### Authentication

| Export | Description |
|--------|-------------|
| `IAuthProvider` | Authentication provider interface |
| `AuthProviderFactory` | Provider registry and factory |
| `NewUserBase` | Base class for custom new user handling |
| `TokenExpiredError` | Token expiration error class |
| `getSystemUser(dataSource?)` | Retrieve the system user |
| `getSigningKeys(issuer)` | Get JWT signing keys for an issuer |
| `extractUserInfoFromPayload(payload)` | Extract user info from JWT claims |
| `verifyUserRecord(email, ...)` | Verify and optionally create a user record |

#### Scope Authorization

| Export | Description |
|--------|-------------|
| `CheckAPIKeyScope(apiKeyId, scopePath, contextUser, options?)` | Check API key scope |
| `CheckAPIKeyScopeAndLog(apiKeyId, scopePath, contextUser, usageDetails, options?)` | Check scope with usage logging |
| `RequireScope(scopePath, options?)` | Create a reusable scope checker |
| `RequireViewRun` | Pre-built scope checker for `view:run` |
| `RequireQueryRun` | Pre-built scope checker for `query:run` |
| `RequireAgentExecute` | Pre-built scope checker for `agent:execute` |

#### Resolver Base Classes

| Export | Description |
|--------|-------------|
| `ResolverBase` | Base class for all resolvers |
| `RunViewResolver` | Base resolver for view operations |
| `PushStatusResolver` | Status update resolver with pub/sub |

#### Utility Functions

| Export | Description |
|--------|-------------|
| `GetReadOnlyDataSource(dataSources, options?)` | Get read-only connection pool |
| `GetReadWriteDataSource(dataSources)` | Get read-write connection pool |
| `GetReadOnlyProvider(providers, options?)` | Get read-only provider instance |
| `GetReadWriteProvider(providers, options?)` | Get read-write provider instance |

#### GraphQL Inputs

| Export | Description |
|--------|-------------|
| `KeyValuePairInput` | Generic key-value input type |
| `DeleteOptionsInput` | Delete operation options |

#### Directives

| Export | Description |
|--------|-------------|
| `RequireSystemUser` | Decorator restricting access to system users |
| `Public` | Decorator marking endpoints as publicly accessible |
| `configInfo` | Parsed server configuration singleton |
| `DEFAULT_SERVER_CONFIG` | Default configuration values |

## Performance

### Response Compression

JSON and text responses larger than 1 KB are automatically compressed using negotiated Brotli (`br`, quality 4) or gzip (level 6), with weak `ETag` / `If-None-Match` (`304 Not Modified`) handling and a bounded 32 MB LRU cache (`PrecompressedResponseCache` / `SharedPrecompressedResponseCache`). Non-compressible content types (SSE, images, video, audio, archives, byte ranges) bypass buffering and compression. Exported HTTP middleware utilities include `CreateCompressionAndEtagMiddleware`, `EnableGraphQLCompressionHits`, `NegotiateContentEncoding`, `ComputeWeakETag`, and `DoesIfNoneMatchMatch`.

### Connection Pooling

Database connections are managed via `mssql` connection pools. Configure pool size in `databaseSettings.connectionPool`:

```javascript
connectionPool: {
  max: 50,      // Maximum connections
  min: 5,       // Minimum connections
  idleTimeoutMillis: 30000,
  acquireTimeoutMillis: 30000,
}
```

**Recommended settings:**
- Development: `max: 10, min: 2`
- Production: `max: 50, min: 5`
- High load: `max: 100, min: 10`

### SQL Server read-only checkout validation

`databaseSettings.connectionPool.readOnlyValidation` accepts `'query'` (default) or `'socket'`. The option applies only to the dedicated SQL Server pool created when both read-only credentials are configured. The read-write pool, CodeGen and PostgreSQL are unaffected. Without a dedicated pool the setting has no effect.

By default, the driver executes a validation query on checkout. With `'socket'` the driver checks the local connection state and socket instead. This removes a round trip on each checkout. An idle connection can look healthy locally after the remote endpoint or a proxy has dropped it. The first real read may then time out or fail. Use the default for deployments that require an end-to-end probe.

To evaluate the option, start with one read replica of MJAPI against the same SQL endpoint as a control. Compare successful reads per second, pool acquisition time, query errors, timeout counts and p95 after a long idle interval. Include a connection interruption in a test environment. Revert to `'query'` or omit the setting and restart the instance if first reads after idle regress.

### The Read-Only Login

Ad-hoc SQL (`ExecuteAdhocQuery`), `TestQuerySQL` and query specs run caller-supplied SQL as the read-only login (`dbReadOnlyUsername` / `dbReadOnlyPassword`). Without one, ad-hoc SQL is refused. Grant that login **`SELECT` on the entity base views and nothing else**:

- no access to the base tables behind them;
- no membership of PostgreSQL's `pg_read_server_files`, or any SQL Server permission to reach files or other servers.

MJAPI checks what SQL reads in two ways. It refuses a table reference that isn't a readable entity view, and it refuses functions that run SQL given as a string or read files (`query_to_xml`, `ts_stat`, `pg_read_file`, `OPENROWSET`, …). The login's own grants are still the only limit that SQL can never get around. On PostgreSQL, MJAPI logs a warning at startup if the read-only login can read base tables in the core schema or server files.

### Database Settings on PostgreSQL

PostgreSQL reads the same `databaseSettings` as SQL Server, with the same defaults. There are no PostgreSQL-only settings.

| Setting (default) | SQL Server | PostgreSQL |
|---|---|---|
| `requestTimeout` (30,000) | Driver request timeout: a client-side timer over the whole request | `statement_timeout` on every pooled connection |
| `connectionPool.max` / `min` (50 / 5) | Pool size | Pool size. The read-only pool is capped at 10 and keeps no idle minimum |
| `connectionPool.readOnlyValidation` (query) | Dedicated read-only checkout probe, optionally `socket` | Ignored |
| `connectionPool.idleTimeoutMillis` (30,000) | Idle connection eviction | Idle connection eviction |
| `connectionPool.acquireTimeoutMillis` (30,000) | Wait for a pooled connection | `connectionTimeoutMillis` (see below) |
| `connectionTimeout` (45,000) | Time to open a connection | Not used |
| `dbReadOnlyUsername` / `dbReadOnlyPassword` | Read-only pool | Read-only pool; falls back to `PG_READ_ONLY_USERNAME` / `PG_READ_ONLY_PASSWORD` |

Where the two platforms cannot match:

- **One connection timeout.** The `pg` pool has a single `connectionTimeoutMillis` covering both waiting for a free slot and opening a connection. It is fed from `acquireTimeoutMillis`; `connectionTimeout` is not used.
- **The request timeout measures something different.** SQL Server's `requestTimeout` is a client-side timer over the whole request, including reading rows. PostgreSQL's `statement_timeout` is execution time on the server, per statement. A query that executes quickly but returns rows slowly is cut off on SQL Server and not on PostgreSQL.
- **Idle transactions.** PostgreSQL also gets `idle_in_transaction_session_timeout`, set to twice `requestTimeout`, so a connection left inside an open transaction is closed. SQL Server has no counterpart, so there is no setting for it.
- **Connection count.** MJAPI opens two PostgreSQL pools at up to `connectionPool.max` each (a raw compatibility pool and the provider pool), plus the read-only pool (up to 10) and, when `CODEGEN_DB_USERNAME` is set, a CodeGen pool of 10. With the default of 50, that can exceed PostgreSQL's default `max_connections` of 100. Size `max` with this in mind. SQL Server opens a primary pool and can also open dedicated read-only and CodeGen pools when those logins are configured.
- **Encryption.** SQL Server uses `encrypt` with `DB_TRUST_SERVER_CERTIFICATE`. On PostgreSQL, connections the data provider opens itself use SSL when `NODE_ENV` is `production`; the pools MJAPI opens directly (the compatibility, read-only and CodeGen pools) do not set SSL.

### Metadata Caching

Entity metadata is loaded once at startup and shared across all per-request provider instances. The cache refresh interval is configurable:

```javascript
databaseSettings: {
  metadataCacheRefreshInterval: 180000,  // 3 minutes
}
```

Saved-query metadata is not part of that cache. `QueryEngine` (`@memberjunction/core-entities`) loads and caches it, so by default the server neither reads the query items of the `MJ_Metadata` dataset nor refreshes metadata when a query is saved. Set `databaseSettings.loadQueryMetadata: true` only while code still reads the deprecated `Metadata.Queries`, `QueryFields`, … getters, which are empty otherwise; the setting is removed with them in 7.0. Use the same value on every server that shares a metadata cache.

### Authentication Token Caching

Validated JWT tokens are cached using an LRU cache (`AuthCache`), storing both the `UserPayload` and the decoded `jwt.JwtPayload` claims to avoid repeated cryptographic verification and base64 decoding for the same token within its lifetime.

### Scalability & Cache Broadcast Architecture

MJServer implements a 4-pillar horizontal and vertical scalability architecture. For full details, refer to the **[Server Scaling and Broadcast Architecture Guide](../../guides/SERVER_SCALING_AND_BROADCAST_ARCHITECTURE.md)**.

#### 1. Pluggable Cache Invalidation Broadcast Providers (`CacheInvalidationBroadcastManager`)
Every entity save/delete is assigned a monotonically increasing sequence number (`X-MJ-Cache-Seq` and `X-MJ-Server-ID` HTTP headers + `Sequence` field on `CacheInvalidationNotification`) and stored in a bounded ring buffer for deterministic client delta catch-up (`GetCacheInvalidationsSince(sinceSequence)`).

Permission and RLS filtering is coalesced by **Role Fingerprint Bucket** ($O(\text{Roles})$ instead of $O(\text{Subscribers})$), and can be offloaded to managed cloud WebSocket planes registered via `@RegisterClass(BaseCacheInvalidationBroadcastProvider, ...)`:
- **`SequencedRoleBucket`** (default): In-process + Redis Pub/Sub role-bucket memoization.
- **`AzureWebPubSub`**: Offloads fan-out to Azure Web PubSub groups (`mj.role.<roleFingerprint>`).
- **`AWSIoTCore`**: Offloads fan-out to AWS IoT Core MQTT topics (`mj/cache/role/<roleFingerprint>`).
- **`GCPPubSub`**: Publishes role-bucketed messages to Google Cloud Pub/Sub topics with `roleFingerprint` attributes.

#### 2. $O(1)$ Session-Scoped `PushStatusUpdates` Routing
`PushStatusUpdates(sessionId)` routes status messages directly to per-session topics (`PUSH_STATUS_UPDATES:session:<sessionId>`) via `CreateSessionRoutingPubSub` and memoizes parsed JSON payloads via a `WeakMap` (`ParseStatusUpdateMessage`), eliminating $O(N \times M)$ cross-session filter scans and JSON re-parsing.

#### 3. Zero-Copy Per-Request Context & Root-Only Middleware
- **Root-Only `VariablesLoggingMiddleware`**: Applied exclusively to root `Query`, `Mutation`, and `Subscription` fields (`ApplyRootVariablesLoggingMiddleware`) rather than `globalMiddlewares`, avoiding per-field promise allocations on large result sets.
- **Prototype-Delegated Metadata Shell**: Per-request providers reuse the global metadata graph via `Object.create(shared)` (`ProviderBase.CreateSharedMetadataShell`) and defer RxJS transaction subject allocation until `BeginTransaction()` is invoked.

#### 4. Horizontal Scaling via `MJ_SERVER_ROLE`
Split interactive GraphQL/REST traffic from background jobs across multi-replica deployments using `serverRole` (`MJ_SERVER_ROLE`):
- **`all`** (default): Runs HTTP/GraphQL/WebSocket servers and all background workers (`ScheduledJobsService`, `KnowledgeHubIndexingBootstrap`, `ApplicationTrackRecordSyncBootstrap`).
- **`api`**: Serves interactive HTTP/GraphQL/WebSocket traffic only; skips background cron and indexing workers.
- **`worker`**: Runs background workers and a lightweight `/health` probe; skips interactive GraphQL/REST/MCP/A2A route mounting.

## Server Extensions

MJServer supports a plugin architecture that enables auto-discovery and lifecycle management of extension modules. Extensions register Express routes, WebSocket endpoints, or background workers, publish services, and participate in health checks and graceful shutdown — all without modifying MJServer source code.

> **Important**: Server extensions are the **only sanctioned mechanism** for mounting custom HTTP endpoints and external service adapters into MJServer. Do not hardcode new `app.use()` or `app.post()` mounts directly inside `serve()`.

For full architecture details, refer to the **[Server Extensions Guide](../../guides/SERVER_EXTENSIONS_GUIDE.md)**.

### How It Works

1. Extensions implement `BaseServerExtension` from `@memberjunction/server-extensions-core` and register via `@RegisterClass(BaseServerExtension, 'DriverClassName')`.
2. Extensions declare their lifecycle phase (`'pre-auth'` or `'post-auth'`) via `DefaultPhase`:
   - **`pre-auth`**: Mounted before MJ authentication middleware. Ideal for external webhooks that carry provider signatures (Slack HMAC, Teams Bot Framework JWT, Twilio signatures).
   - **`post-auth`**: Mounted after MJ authentication and context middleware (`mwPostAuth`). Guaranteed to run under authenticated `req.user` context.
3. Extensions can declare services in their `Initialize()` return (`Service: myService`). These are auto-registered into `ServerExtensionServiceRegistry`.
4. After all extensions across both phases are mounted, `ServerExtensionLoader` awaits `OnAllExtensionsMounted(context)` across all extensions for cross-extension service wiring.
5. Core integrations (Twilio, Vonage, RingCentral, Teams meetings) register their management services directly into `loader.Services` under `'TwilioTelephonyService'`, `'VonageTelephonyService'`, `'RingCentralTelephonyService'`, and `'TeamsMeetingsService'`.
6. Open App server packages listed in `dynamicPackages.server[]` declare their extensions (`MJ_SERVER_EXTENSIONS` export or `package.json` `memberjunction.serverExtensions`). The host `mj.config.cjs` `serverExtensions[]` overlays those by `DriverClass`.
7. Core routes (`/graphql`, `/health`, `/auth`, `/media`, `/schema`, `/mcp`) are protected by a reserved roots registry; extensions attempting to claim a reserved root fail closed during bootstrap.
8. MJServer's global CORS middleware runs before every extension. An extension with its own origin policy sets `OwnsCORS: true` in its config; global CORS then skips its `RootPath`, so its preflights reach the extension and no origin is reflected onto its responses. See the guide's "Owning CORS for Your RootPath" section. Express's `X-Powered-By` header is disabled app-wide.

### Configuration

```javascript
// mj.config.cjs
module.exports = {
    serverExtensions: [
        {
            Name: 'SlackIntegration',
            Enabled: true,
            DriverClass: 'SlackMessagingExtension',
            RootPath: '/webhook/slack',
            Phase: 'pre-auth',
            Settings: {
                DefaultAgentName: 'Sage',
                ContextUserEmail: 'bot@company.com',
                BotToken: process.env.SLACK_BOT_TOKEN,
                SigningSecret: process.env.SLACK_SIGNING_SECRET,
            }
        },
        {
            Name: 'TeamsIntegration',
            Enabled: true,
            DriverClass: 'TeamsMessagingExtension',
            RootPath: '/webhook/teams',
            Phase: 'pre-auth',
            Settings: {
                DefaultAgentName: 'Sage',
                ContextUserEmail: 'bot@company.com',
                MicrosoftAppId: process.env.MICROSOFT_APP_ID,
                MicrosoftAppPassword: process.env.MICROSOFT_APP_PASSWORD,
            }
        }
    ]
};
```

### Health Monitoring

MJServer exposes an aggregate health check endpoint for all loaded extensions:

```
GET /health/extensions
```

Returns `200` when all extensions are healthy, `503` when any extension reports unhealthy.

### Available Extensions

| Package | Extensions | Description |
|---|---|---|
| [`@memberjunction/messaging-adapters`](../MessagingAdapters/) | `SlackMessagingExtension`, `TeamsMessagingExtension` | Slack & Teams integration for MJ AI agents |

### Creating Custom Extensions

See [`@memberjunction/server-extensions-core`](../ServerExtensionsCore/) and the **[Server Extensions Guide](../../guides/SERVER_EXTENSIONS_GUIDE.md)** for complete documentation on building custom extensions.

## Graceful Shutdown

The server registers handlers for `SIGTERM` and `SIGINT` to:

1. Shut down all server extensions (in reverse order of loading)
2. Stop the scheduled jobs service
3. Close the HTTP server
4. Force-exit after a 10-second timeout if graceful shutdown stalls

Unhandled promise rejections are caught and logged without crashing the server.

## Dependencies

### Core MemberJunction Packages

| Package | Purpose |
|---------|---------|
| [@memberjunction/core](../MJCore/readme.md) | Core metadata, entities, RunView |
| [@memberjunction/core-entities](../MJCoreEntities/readme.md) | Generated entity classes |
| [@memberjunction/global](../MJGlobal/README.md) | ClassFactory, event system |
| [@memberjunction/sqlserver-dataprovider](../SQLServerDataProvider/README.md) | SQL Server data provider |
| [@memberjunction/graphql-dataprovider](../GraphQLDataProvider/README.md) | GraphQL field mapping |
| [@memberjunction/config](../Config/README.md) | Configuration utilities |
| [@memberjunction/api-keys](../APIKeys/README.md) | API key engine and scope evaluation |
| [@memberjunction/encryption](../Encryption/README.md) | Field-level encryption engine |

### AI Packages

| Package | Purpose |
|---------|---------|
| [@memberjunction/ai](../AI/README.md) | AI engine abstraction |
| [@memberjunction/ai-prompts](../AI/Prompts/README.md) | AI prompt execution |
| [@memberjunction/ai-agents](../AI/Agents/README.md) | AI agent framework |
| [@memberjunction/ai-core-plus](../AI/CorePlus/README.md) | AI prompt parameters |
| [@memberjunction/aiengine](../AI/Engine/README.md) | AI engine orchestration |
| [@memberjunction/ai-provider-bundle](../AI/Providers/Bundle/README.md) | Bundled AI providers |

### Infrastructure Packages

| Package | Purpose |
|---------|---------|
| [@memberjunction/scheduling-engine](../Scheduling/engine/README.md) | Scheduled job execution |
| [@memberjunction/actions](../Actions/README.md) | Action framework |
| [@memberjunction/templates](../Templates/README.md) | Template engine |
| [@memberjunction/notifications](../Communication/notifications/README.md) | Notification system |
| [@memberjunction/storage](../MJStorage/readme.md) | File storage |
| [@memberjunction/communication-ms-graph](../Communication/providers/MSGraph/README.md) | MS Graph communications |
| [@memberjunction/communication-postmark](../Communication/providers/postmark/README.md) | Postmark communications |
| [@memberjunction/communication-sendgrid](../Communication/providers/sendgrid/README.md) | SendGrid communications |

### Third-Party Dependencies

| Package | Purpose |
|---------|---------|
| `@apollo/server` | GraphQL server |
| `express` | HTTP framework |
| `type-graphql` | TypeScript GraphQL decorators |
| `mssql` | SQL Server client |
| `jsonwebtoken` / `jwks-rsa` | JWT verification |
| `graphql-ws` / `ws` | WebSocket subscriptions |
| `compression` | Response compression |
| `cosmiconfig` | Configuration file discovery |
| `cloudevents` | CloudEvent emission |
| `zod` | Configuration schema validation |

## Related Packages

- [@memberjunction/server-bootstrap](../ServerBootstrap/README.md) -- Pre-built class registration manifest for tree-shaking prevention
- [MJAPI](../MJAPI/README.md) -- Reference server application that consumes this package
- [@memberjunction/core](../MJCore/readme.md) -- Core framework that MJServer exposes via API
- [Caching & Pub/Sub Guide](../../guides/CACHING_AND_PUBSUB_GUIDE.md) -- Comprehensive guide to caching architecture, Redis cross-server sync, and GraphQL cache invalidation subscriptions

## Troubleshooting

| Issue | Solution |
|-------|----------|
| Authentication errors | Verify environment variables for your auth provider are set |
| Database connection failures | Check `DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD` |
| No resolvers found | Verify resolver paths passed to `serve()` are absolute and use correct glob patterns |
| Transaction errors | Review mutation logic; check that entity operations are within the per-request provider |
| SQL logging access denied | Ensure user has `Type = 'Owner'` in the Users table |
| Metadata not loading | Check `MJ_CORE_SCHEMA` matches your database schema name |
| Token expired errors | Expected behavior for long-lived sessions; client should refresh tokens |

Enable verbose logging:

```bash
DEBUG=mj:*
NODE_ENV=development
```

## Knowledge Hub Resolvers

This package includes GraphQL resolvers for the Knowledge Hub:
- **`SearchKnowledgeResolver`** — Unified search combining vector similarity (Pinecone) with full-text search via `Metadata.FullTextSearch()` and RRF fusion
- **`VectorizeEntityResolver`** — Triggers entity vectorization via `EntityVectorSyncer`
- **`PipelineProgressResolver`** — GraphQL subscription for real-time pipeline progress
- **`FetchEntityVectorsResolver`** — Retrieves vectors and metadata from the vector database for a given entity document

See the **[Full-Text Search Guide](../MJCore/docs/FULL_TEXT_SEARCH_GUIDE.md)** for the complete FTS architecture.

### FetchEntityVectorsResolver

Fetches vectors and their associated metadata from a vector database (e.g., Pinecone) for a specific entity document. Used by the clustering dashboard to obtain raw vectors for visualization.

**How it works:** The resolver performs a zero-vector query against the vector index with an entity metadata filter (`Entity: { $eq: entityName }`). Since the query vector is all zeros, similarity scores are meaningless -- the purpose is purely to retrieve vectors matching the entity filter. This approach is used because Pinecone's list API does not support metadata filtering, but the query API does.

```graphql
query {
  FetchEntityVectors(
    entityDocumentID: "doc-uuid"
    maxRecords: 500
    filter: ""
  ) {
    Success
    Results {
      ID
      Values
      Metadata
    }
    TotalCount
    ElapsedMs
    ErrorMessage
  }
}
```

| Argument | Type | Default | Description |
|---|---|---|---|
| `entityDocumentID` | `String!` | -- | The entity document whose vector index to query |
| `maxRecords` | `Int` | `1000` | Maximum number of vectors to return |
| `filter` | `String` | -- | Reserved for future metadata filter extensions |

The resolver resolves the vector index for the entity document using a fallback chain: explicit `VectorIndexID` on the document, then matching by `VectorDatabaseID` + `EmbeddingModelID`.

## Smart Filter Preview (`SmartFilterPreviewResolver`)

`SmartFilterPreviewResolver` (exported alongside `SmartFilterPreviewResult` and `SMART_FILTER_PREVIEW_MAX_PROMPT_LENGTH` from `@memberjunction/server`) exposes the `PreviewSmartFilter` GraphQL query for generating ephemeral, field-level-security-safe SQL `WHERE` clause previews from natural language without persisting or mutating an `MJ: User Views` record:

```graphql
query PreviewSmartFilterQuery($entityName: String!, $prompt: String!, $alternateBaseView: String) {
  PreviewSmartFilter(entityName: $entityName, prompt: $prompt, alternateBaseView: $alternateBaseView) {
    Success
    WhereClause
    UserExplanation
    ErrorMessage
  }
}
```

- **Authorization & Configuration Gates**: Marked with `@RefuseScopeLimitedPrincipals()`, requires an authenticated caller, enforces `configInfo.viewingSystem.enableSmartFilters === true`, validates `prompt` length against `SMART_FILTER_PREVIEW_MAX_PROMPT_LENGTH` (4,096 characters), verifies `view:run` (target entity) and `prompt:execute` API key scopes, checks `CanRead` permission on the target entity, and validates any `alternateBaseView` is registered and `IsUsable`.
- **FLS-Filtered Prompt Assembly**: Instantiates an unsaved `MJ: User Views` entity with `ContextCurrentUser` set so `MJUserViewEntityServer` omits FLS-denied fields and unreadable related/FK/`MJ: Lists` metadata from the LLM prompt.
- **Fail-Closed SQL Screening**: Rejects any generated `WhereClause` that fails `assertClientClauseUsesEntityBaseViews` (`LeaveUnparseableToProvider: false`), `ScanSQLForScreening` lexical checks (comments, unclassifiable tokens, DML/DDL keywords, semicolons, `xp_`), or `FieldSecuritySQLGate.FindViolation` AST field-level security screening.

## Meeting Collaboration Resolver (`MeetingResolver`)

`MeetingResolver` exposes typed GraphQL queries and mutations for meeting scheduling, instant meetings (`CreateInstantMeeting` with a collision-safe 10-character `JoinCode` and zero required AI agent), lobby admissions, dial-in codes, ordered recording segments (`MeetingRecordingSegments`, strictly enforcing Host or unbanned participant authorization alongside database RLS), host/co-host moderation (`PromoteToCoHost`, `HostMuteParticipant`, `HostMuteAll`, `RequestParticipantUnmute`, `StopParticipantVideo`, `RemoveAndBanParticipant`, `LockMeeting`, `ReclaimHost`, `UpdateMeetingScreenSharePolicy`, `SetParticipantScreenSharePermission`), `MeetingChatMessages` (backed by DB RLS DM isolation), `SendMeetingChatMessage`, `ToggleMeetingChatReaction`, `UpdateMeetingChatPolicy`, and server `BaseSpeechToText` live captions (`StartMeetingCaptions`, `StopMeetingCaptions`) with WebVTT sidecar persistence (`Meeting.TranscriptID`, `Meeting.CaptionsFileID`). The resolver retains class-level `@RefuseScopeLimitedPrincipals()` so external guest credentials cannot invoke workspace meeting endpoints.

`RealtimeBridgeResolver` complements this with `@RefuseScopeLimitedPrincipals()`-protected multi-segment recording controls (`StartLiveKitRecording`, `StartLiveKitRoomRecording`, `PauseLiveKitRoomRecording`, `ResumeLiveKitRoomRecording`, `StopLiveKitRecording`, and `RecordingStorageStatus`), supporting `Composite` and `AudioOnly` modes, E2EE refusal (`E2EE_RECORDING_UNSUPPORTED`), `RecordingPaused`/`RecordingResumed` `mj.moderation` broadcasts, and idempotent `egress_ended` registration into `MJ: Meeting Recording Segments` and `MJ: Files`.

## External Guest Access & Pre-JWT Waiting Room (`GuestMeetingResolver`)

`GuestMeetingResolver` provides fail-closed unauthenticated guest meeting entry (`ResolveGuestMeetingPreview`, `StartGuestMeetingSession`) and a pre-JWT Waiting Room workflow (`RequestWaitingRoomAdmission`, `PollGuestAdmissionStatus`, `PostWaitingRoomLobbyMessage`) paired with `@RefuseScopeLimitedPrincipals()` host management mutations (`ListWaitingRoomEntries`, `AdmitWaitingRoomEntry`, `AdmitAllWaitingRoom`, `DenyWaitingRoomEntry`, `CreateMeetingGuestInvite`):

- **Configuration (`magicLink.meetingGuestSharing.enabled`)**: Controlled under `mj.config.cjs` / `configInfo.magicLink.meetingGuestSharing.enabled` (boolean, defaults to `true`). Setting `enabled: false` fails closed on both `CreateMeetingGuestInvite` minting and Magic Link redemption (`MagicLinkService`) for `MJ: Meetings` resource-share invitations.
- **Scoped Magic Link Credentials**: Guest sessions bind `MagicLinkScope` (`{ ResourceType: 'MJ: Meetings', ResourceID }`) onto RS256 session tokens so a guest token for one meeting is rejected on every other meeting.
- **Passcode Hashing & Dual-Key Rate Limiting**: Passcodes use salted `scrypt` digests verified in constant time and are guarded by `PasscodeRateLimiter` across both `(ClientIp, MeetingID)` and aggregate `MeetingID` buckets.
- **Zero Pre-Admission LiveKit JWTs**: While `WaitingRoomEnabled` is active or a Waiting Room entry status is `Waiting` or `Denied`, `StartGuestMeetingSession` and `PollGuestAdmissionStatus` never issue a LiveKit room JWT or expose internal `RoomName`.
- **Native Database Row-Level Security**: `MJ: Meetings`, `MJ: Meeting Participants`, and `MJ: Meeting Waiting Room Entries` enforce database RLS filters restricting reads and writes to the host, unbanned participants/co-hosts, and linked entries.

## Public Edge Security & Anonymous Embeds

`@memberjunction/server` provides a reusable security substrate for unauthenticated public endpoints (`MJ: Public Endpoints`) and externally embedded magic-link resources:

### Public Edge Components (`publicEdge/`)

| Component | Responsibility |
|---|---|
| `PublicEdgeGuard` | Fail-closed CORS evaluation (`AllowAnyOrigin` defaults to `false`; empty `AllowedOrigins` rejects cross-origin requests and wildcards never emit `Access-Control-Allow-Credentials: true`), automatic `Content-Security-Policy: frame-ancestors` emission (`'none'` when `AllowedFrameDomains` is empty), payload size checks, bot filtering, rate limiting, Turnstile verification, honeypot verification, and scoped public session validation. |
| `RedisPublicRateLimiter` / `InMemoryPublicRateLimiter` | Executes an atomic Lua ZSET sliding-window script (`ZREMRANGEBYSCORE`, `ZCARD`, optional burst `ZCOUNT`, `ZADD`, `PEXPIRE`) on Redis and automatically degrades to `InMemoryPublicRateLimiter` whenever Redis is disconnected or errors so rate-limit enforcement never drops silently. |
| `PublicClientIdentityResolver` | Resolves client IP (`CF-Connecting-IP`, right-to-left `X-Forwarded-For`, `X-Real-IP`) and edge geo headers strictly when the peer IP belongs to `TrustedProxyCIDRs` / `TrustedProxyCount`, and projects cookies/hidden fields through `CookieCaptureAllowlist` and `HiddenFieldAllowlist` into `PublicTrackingContext`. |
| `PublicEndpointResolver` | Resolves active `MJ: Public Endpoints` policies by `PublicKey` or `(ResourceType, Slug)` with TTL caching (`InvalidateCache` support) and fail-closed header normalization. |
| `TurnstileVerifier` | Verifies Cloudflare Turnstile tokens against `/siteverify`, forwards `remoteip`, enforces `ExpectedHostnames` (rejecting tokens solved on foreign domains even if upstream `success` is `true`), and fails closed on network or timeout errors. |
| `CreateHoneypotChallenge` / `VerifyHoneypot` | Mints and validates HMAC-SHA256 signed timestamp tokens bound to optional endpoint keys alongside empty-trap checks, minimum fill duration, expiration, and optional single-use nonce `ReplayStore` protection. |
| `PublicSessionTokenService` | Mints and verifies scope-confined RS256 public session JWTs bound to an endpoint resource, and resolves principals exclusively to the shared `Anonymous` user (`PUBLIC_ANONYMOUS_USER_ID`)—explicitly refusing any fallback to `SystemUser` or privileged owners (`AssertNonSystemPublicPrincipal`). |

### Anonymous Embed Invites (`MagicLinkService`)

`MagicLinkService` (and the `IServerExtensionMagicLinkService` contract in `@memberjunction/server-extensions-core`) supports `Kind = 'anonymous-embed'` invites alongside `'app-session'` and `'resource-share'`:

- **`MintAnonymousResourceInvite(params, actingUser, provider)`**: Creates an anonymous resource-scoped invite. When `Kind` is `'anonymous-embed'`, non-empty `AllowedDomains` are validated, normalized, persisted into `MJ: Magic Link Invite Allowed Domains` (failing closed and revoking the invite if domain persistence fails), and optional `RedirectPathTemplate` values are validated as safe relative paths.
- **Embed Frame & Origin Enforcement**: `GetEmbedFramePolicyForToken` and `RedeemInvite` enforce `MJ: Magic Link Invite Allowed Domains` against request `Origin`/`Referer` headers and emit matching `Content-Security-Policy: frame-ancestors` headers (`403` `domain_not_allowed` on violations without burning invite uses).
- **Lifecycle Controls**: `RevokeInvite` and `SetInviteExpiry` allow authorized issuers and server extensions to revoke links or adjust expiration timestamps dynamically.

## Anonymous Visitors & High-Throughput Engagement Events

`@memberjunction/server` provides a unified first-party visitor identity and behavioral event ingestion subsystem (`src/visitors/`) shared by MJ Pages, Forms, Orders, and Realtime Widgets:

### Unified Anonymous Visitor Identity (`CoreVisitorService`)

`CoreVisitorService` (`src/visitors/CoreVisitorService.ts`) manages `MJ: Visitors` records across all public surfaces, and `src/realtimeWidget/visitorIdentity.ts` delegates directly to it so widget conversations and page visits resolve through a single identity store:

- **SHA-256 Cookie Hashing (`VisitorKeyHash`)**: Opaque client-side `mj_vid` cookie tokens are hashed via `HashVisitorKey` (64-character lowercase SHA-256 hex) before lookup or persistence. Raw cookie secrets are never stored in database rows or work-queue payloads.
- **Conservative Identity Resolution & Cross-Principal Collision Guard**: Visitors progress strictly through `Anonymous` → `Enrichment Inferred` → `Self Asserted` → `Verified`. Third-party enrichment recorded via `RecordEnrichment` is isolated inside `Visitor.EnrichmentProfile`, never mutates `PrincipalEntityID` or `PrincipalRecordID`, bypasses server RunView caches (`BypassCache: true`), and uses conditional SQL updates and concurrent erasure/opt-out reconciliation so an in-flight enrichment write can never revive an erased visitor or overwrite concurrent `Denied`, `Sec-GPC`, opt-in reset, or `enrichment: false` signals. `RecordSelfAssertedIdentity`, `PromoteVerifiedIdentity`, `MergeVisitorIdentity`, and `MergeWidgetVisitorIdentity` enforce strict GDPR erasure isolation: erased visitors (including concurrent `ForgetVisitor` races) are never re-identified, widget conversations and AI Agent Notes are never linked or re-keyed for an erased visitor, SQL providers guard mutations with `WHERE IsErased = 0`/`FALSE` (rolling back merge and cluster-promotion transactions atomically on any concurrent erasure), and entity-only providers re-verify committed state (`BypassCache: true`) and apply compensating re-erasure if an erasure lands mid-save. `PromoteVerifiedIdentity`, `RecordSelfAssertedIdentity` (when binding a principal), `MergeVisitorIdentity`, `FindVisitorsForPrincipal`, `ResolveIdentityByEmail`, and widget conversation promotion inspect the target principal entity's primary-key metadata (`IsSingleUuidPrimaryKeyEntity` / `NormalizeVisitorPrincipalRecordID` / `VisitorPrincipalRecordIdsEqual`): single-column UUID primary keys (`uniqueidentifier` / `uuid`, or valid UUIDs when `EntityInfo` is unavailable) are canonicalized via `NormalizeUUID`, compared case-insensitively via `UUIDsEqual`, and queried across dialects with `IN ('<lower>', '<UPPER>')`, while non-UUID and composite primary keys preserve strict case-sensitive equality even under case-insensitive SQL collations. All identity-promotion and merge paths fail closed with `Reason: 'conflicting_verified_principal'` rather than overwriting or merging a visitor cluster or conversation already bound to a different principal. Default email-based principal lookup resolves against `MJ: Users` (keyed by `Email`) unless a custom target entity is configured.
- **Jurisdiction-Aware Consent Enforcement**: `EvaluateVisitorConsent`, `IsOptInTrackingJurisdiction`, `FindActiveJurisdiction`, and `UpdateConsentState` enforce `TrackingConsentState` (`Unknown` | `Granted` | `Denied`), active `JurisdictionID` lookups (`Status = 'Active'`, validating UUID syntax before querying `MJ: Jurisdictions` and falling back cleanly to `JurisdictionCode` or `null` when a non-UUID ID is supplied, blocking tracking and enrichment in opt-in jurisdictions such as EU/EEA, GB, CH, and BR until `Granted`), `Sec-GPC: 1` (`GlobalPrivacyControl`), and granular `Configuration.ConsentCategories`. Both `EvaluateVisitorConsent` and the conditional SQL privacy predicates (`jsonb_typeof` + strict `'true'::jsonb` checks on PostgreSQL; `ISJSON` + `OPENJSON` type-aware checks on SQL Server) fail closed on any defined `analytics` or `enrichment` category value that is not strict boolean `true` (such as `null`, `"true"`, numbers, arrays, or objects) as well as any malformed non-object `Configuration` or `ConsentCategories` container, while omitted categories remain governed by `TrackingConsentState`.
- **Attribution-Preserving Transactional Merge & Transitive Descendant Propagation (`MergeVisitorIdentity` / `PromoteVerifiedIdentity`)**: Consolidates multiple anonymous devices or sessions (using `BypassCache: true` lookups across source, target, cycle detection, and transitive BFS descendants up to `MAX_VISITOR_MERGE_CHAIN_HOPS`) by setting `MergedIntoVisitorID` onto the canonical target while preserving the earliest first-touch attribution, latest last-touch attribution, highest identity confidence, principal bindings, and conservative privacy opt-outs (`TrackingConsentState = 'Denied'`, `GlobalPrivacyControl = true`, and any non-`true` `ConsentCategories` entry normalized to strict `false` take precedence on merge, with self-merge, cycle, and conflicting-principal protection). Both `MergeVisitorIdentity` (covering transitive descendants of both `source` and `canonicalTarget`) and `PromoteVerifiedIdentity` / `RecordSelfAssertedIdentity` (when binding a principal) track all participating rows in `ClusterMutationTracker` and transactionally stamp flattened `MergedIntoVisitorID = canonical.ID` alongside the canonical visitor's `PrincipalEntityID`, `PrincipalRecordID`, `IdentityConfidence`, `ResolvedAt`, and `ResolutionSource` across every non-erased descendant (guarded by `WHERE IsErased = 0`/`FALSE` on SQL providers), rolling back atomically on any save failure or concurrent erasure so single-join retroactive attribution queries resolve pre-signup events regardless of merge-vs-promotion ordering.
- **GDPR Right-to-be-Forgotten (`ForgetVisitor`)**: Validates any supplied `ApplicationID` as a canonical UUID before opening a transaction (returning `Success: false` immediately on invalid UUIDs), loads the visitor cluster with `BypassCache: true`, clears `EnrichmentProfile`, `FirstTouchAttribution`, `LastTouchAttribution`, `Configuration`, `PrincipalEntityID`, `PrincipalRecordID`, `ResolutionSource`, and `ResolvedAt`, sets `IsErased = true` and `TrackingConsentState = 'Denied'` across the visitor and any merged source visitors, anonymizes PII-bearing columns (`PrincipalEntityID`, `PrincipalRecordID`, `Properties`, `SessionID`, `ClickID`, and both `?` query strings and `#` URL fragments on `PageURL`) on linked `MJ: Engagement Events` rows via set-based parameterized SQL (returning `EventsAnonymized`), and archives linked widget `MJ: AI Agent Notes` while clearing `Conversation.VisitorKey` across every erased cluster member (`VisitorKey IN (...clusterHashes, rawKey)`). Cluster saves, event anonymization, and widget cleanup run inside `RunInEntityTransaction` when supported by the provider, returning `Success: true` with empty `Errors` only when every step persists cleanly (otherwise rolling back and returning `Success: false` with diagnostic `Errors`).
- **Automatic Shared-Provider Transaction Isolation**: `ForgetVisitor`, `MergeVisitorIdentity`, and `MergeWidgetVisitorIdentity` inspect `DatabaseProviderBase.CapturePostCommitToken()` synchronously before their first `await`. When the calling async scope is **not** already inside a caller-owned ambient transaction (`Epoch == null`) and the provider implements `CreateIndependentInstance()`, `CoreVisitorService` clones an isolated provider once for all reads, entity saves, `ExecuteSQL` calls, and transactions (and always calls `ReleaseIndependentInstance()` and `DetachInvalidationListeners()` in `finally`), preventing concurrent operations on a shared provider (such as `WidgetSessionService` callers) from rolling back committed GDPR erasures or merges. Callers that intentionally own an active outer transaction (`Epoch != null`) continue executing directly on `provider` so operations enlist via savepoints.
- **Direct-SQL Cache & Dedup Invalidation (`InvalidateDirectSqlEntityCaches`)**: Every successful direct `ExecuteSQL(..., { isMutation: true })` mutation on `MJ: Visitors` (consent CAS, enrichment, identity promotion, merge target/source, visit CAS, touch attribution) or `MJ: Engagement Events` (GDPR anonymization and `AllowCreateAPI = false` worker ingestion inserts) immediately invalidates `ProviderBase.InvalidateRunViewDedupCache([entityName])` across the active provider, any registered parent/ancestor providers (`RegisterOwnedIsolatedProvider` chain), and the active `Metadata.Provider` (when distinct), raises a `remote-invalidate` `BaseEntityEvent` on `MJGlobal` so `ProviderBase`'s static write-invalidation bus fans out `invalidateInflightViewsForEntity(entityName)` across every live `ProviderBase` instance, and awaits `LocalCacheManager.Instance.InvalidateEntityCaches(entityName, rootProvider)` when initialized. Whenever executed inside an open transaction, it registers a post-commit `RunAfterCommit` callback running the same invalidation pass after `COMMIT` so no pre-commit cache slot survives. `RegisterOwnedIsolatedProvider`, `UnregisterOwnedIsolatedProvider`, `ReleaseOwnedIsolatedProvider`, `InvalidateDirectSqlEntityCaches`, and `CreateBeaconRequestProviderResolver` are exported directly from `@memberjunction/server`.

### Buffered Engagement Event Ingestion (`EngagementEventService` & `BotEventClassifier`)

`EngagementEventService` (`src/visitors/EngagementEventService.ts`) and `BotEventClassifier` (`src/visitors/BotEventClassifier.ts`) provide high-throughput behavioral telemetry ingestion into `MJ: Engagement Events`:

- **Idempotent Asynchronous WorkQueue Batching (`engagement.ingest`)**: `EnqueueEvent` and `EnqueueBatch` never perform synchronous database writes on the hot request path. Events are validated (including canonical UUID validation on `VisitorID`, `SplitTestID`, `SplitTestVariantID`, `SourceEntityID`, and `PrincipalEntityID`, single-UUID `PrincipalRecordID` canonicalization, `SanitizePageURL` rejecting protocol-relative URLs `//...` and `/\...` while stripping `#` fragments and credentials on both relative and absolute URLs, and bounding client-supplied `OccurredAt` timestamps to `[now - 24h, now + 5min]` with server receipt fallback), assigned a deterministic `EventID`, classified for automated traffic, stripped of raw `mj_vid` cookies (retaining only SHA-256 `VisitorKeyHash`), buffered in memory, and flushed in batches onto the durable `engagement.ingest` WorkQueue topic (draining automatically via `ShutdownRegistry` on graceful shutdown). `Flush()` and `Shutdown()` clear the active drain handle synchronously inside `drain()`'s `finally` block and loop until both `PendingCount === 0` and no drain is in flight, so events enqueued between microtasks never have their timer canceled or remain stranded. Calling `ConfigureEngagementWorkQueue(false)` installs an explicit no-op batch publisher so buffered events drain without calling `WorkQueueEngine.Instance.Publish`. `EngagementIngestWorkHandler` (`@RegisterClass(BaseWorkHandler, 'engagement.ingest')`) processes batches idempotently off the request path: jurisdiction opt-in and `Sec-GPC` consent are evaluated before auto-creating any `MJ: Visitors` record (so unconsented opt-in or GPC visitors leave zero visitor rows until consent is explicitly recorded), duplicate primary-key inserts are skipped, permanent validation/constraint errors on an individual event are dead-lettered/skipped without re-inserting already-persisted events, transient persistence failures retry only unsettled events, visitor touch attribution (`FirstTouchAttribution` / `LastTouchAttribution`) is updated chronologically so out-of-order arrivals remain commutative, and `MJ: Engagement Events` rows persist via dialect-neutral parameterized inserts when `AllowCreateAPI` is disabled.
- **Bot & Link-Scanner Classification (`BotEventClassifier`)**: Classifies search/AI crawlers, email security link scanners, social unfurlers, headless browsers (`HeadlessChrome`, `Playwright`, `Puppeteer`, `navigator.webdriver`), CLI HTTP clients, prefetch headers, and missing User-Agent headers with `IsMachineEvent = true`. Machine hits never overwrite human visitor attribution snapshots and are excluded from analytics and retroactive attribution by default.
- **Retroactive Principal Attribution**: `BuildRetroactiveAttributionSQL` and `QueryRetroactiveAttribution` join `EngagementEvent e LEFT JOIN Visitor v ON v.ID = e.VisitorID` using `COALESCE(e.PrincipalRecordID, v.PrincipalRecordID)` (and `COALESCE(e.PrincipalEntityID, v.PrincipalEntityID)`), attributing pre-signup anonymous events across merged visitor chains automatically once a visitor resolves to a principal while filtering machine hits and erased visitors. `QueryRetroactiveAttribution` validates `Principal.EntityID` as a UUID, canonicalizes and compares single-column UUID primary keys case-insensitively across SQL Server and PostgreSQL (`IN ('<lower>', '<UPPER>')`) while preserving strict case-sensitive equality for non-UUID and composite primary keys (preventing case-insensitive SQL collations from leaking case-distinct non-UUID keys across principals), and excludes visitor-linked events carrying a conflicting stamped principal. `BuildRetroactiveAttributionSQL` emits SQL Server syntax by default (`e.IsMachineEvent = 0`, `COALESCE(v.IsErased, 0) = 0`) and supports PostgreSQL via `Platform: 'postgresql'` or `Provider: { PlatformKey: 'postgresql' }` (emitting double-quoted identifiers, `e."IsMachineEvent" = FALSE` / `COALESCE(v."IsErased", FALSE) = FALSE`, and case-insensitive `LOWER(COALESCE(e."PrincipalRecordID", v."PrincipalRecordID"))` matching for single-UUID primary keys while keeping non-UUID and composite keys strictly case-sensitive).

### Public Engagement Beacon Router (`EngagementBeaconRouter`)

`EngagementBeaconRouter` (`src/visitors/EngagementBeaconRouter.ts`) and `MountEngagementBeaconRoute` (`src/visitors/MountEngagementBeaconRoute.ts`) mount the public beacon router strictly via `ApiRoute('/engagement')` (honoring `MJAPI_BASE_PATH`) and guard every route through `PublicEdgeGuard` (`src/publicEdge/PublicEdgeGuard.ts`) backed by `MJ: Public Endpoints` (`PublicEndpointResolver` key lookup, `Status = 'Active'`, fail-closed `AllowAnyOrigin` / `AllowedOrigins` CORS enforcement, `Content-Security-Policy: frame-ancestors` + `X-Frame-Options: DENY`, max body bytes, `IPublicRateLimiter` sliding-window rate limiting, bot blocking, Cloudflare Turnstile verification, and signed honeypot checks). `PublicEdgeGuard` key verification, CORS checks, and `Content-Length` / `MaxBodyBytes` limits execute before reading or JSON-parsing the request body so unauthorized or oversized payloads are rejected without buffering; immediately after deferred body parsing, `PublicEdgeGuard.EvaluatePostBodyWriteBotChecks` enforces `RequireTurnstile` (`403 turnstile_failed`) and `Configuration.Honeypot` traps across all canonical body locations (`body[fieldName]`, `body.Honeypot.Value`, `body.Payload[fieldName]`) plus full signed `VerifyHoneypot` replay-protected verification whenever `HoneypotSecret` (option or `MJ_PUBLIC_EDGE_HONEYPOT_SECRET`) is configured (`403 honeypot_failed`). Proxy and Cloudflare header trust (`TrustProxyHeaders` and `TrustCloudflareHeaders`) default to `false` (fail-closed), `CF-IPCountry` is honored only when `TrustCloudflareHeaders` is explicitly enabled, and unauthenticated client country override headers are never accepted. For credentialed cross-origin browser `fetch()` requests that carry `X-MJ-Public-Key` / `X-Public-Endpoint-Key` in a header, configuring `PreflightAllowedOrigins` enables fail-closed `204` `OPTIONS` preflight responses emitting `Access-Control-Allow-Origin` and `Access-Control-Allow-Credentials: true` for allow-listed origins while denying all other origins with `403 cors_origin_denied`. Public beacon event bodies never accept client-supplied `VisitorID` or pre-hashed `VisitorKeyHash` fields; the first-party `mj_vid` cookie always takes precedence over any per-event `VisitorKey` (which is accepted only when no cookie is present).

| Route (under `ApiRoute('/engagement')`) | Purpose |
|---|---|
| `POST /events` | Accepts a single event or `{ events: [...] }` JSON batch, buffers into `engagement.ingest`, and responds `202 Accepted` (with `visitorKey` only when a new `mj_vid` was minted **and** `ReturnVisitorKeyInResponse` is enabled — see below) |
| `POST /beacon` | Alias supporting browser `navigator.sendBeacon()` payloads (`text/plain` or `application/json`) |
| `POST /consent` | Updates `Visitor.TrackingConsentState`, active `JurisdictionID`, and granular consent categories; rejects non-UUID `JurisdictionID` (`400 invalid_jurisdiction_id`) and non-object, prototype-polluting, or non-boolean `ConsentCategories` (`400 invalid_consent_categories`) before minting cookies or writing to the database. Edge-detected `CountryCode` takes precedence over request-body jurisdiction fields unless the client supplies a stricter opt-in jurisdiction. A first-time explicit `Granted` without a cookie or `VisitorKey` mints a fresh key (see *First-time opt-in* below); `Unknown` / `Denied` still require an existing key (`400 missing_visitor_key`) |
| `POST /forget` | Validates any optional `ApplicationID` as a UUID (`400 invalid_application_id`) before opening a transaction, then executes transactional GDPR `ForgetVisitor` erasure; clears the first-party `mj_vid` cookie (`Max-Age=0`) and returns `200` only when `Success === true` (durable erasure committed), otherwise returns `500` `forget_failed` without clearing the cookie. A key with no visitor row yet gets a durable erasure tombstone (see *Erasure tombstones* below) and returns `200` with `visitorsErased: 0` |

#### Per-request isolated providers

`ResolveProvider` may be sync or async and is invoked **lazily and at most once per HTTP request**: `PublicEdgeGuard` and `PublicEndpointResolver` accept a lazy `ResolveProvider` callback and invoke it only on an endpoint cache miss or when resolving a public session token principal, so warm-cache `/events`, `/beacon`, and `OPTIONS` preflight requests allocate zero providers. A request-scoped `WeakMap<Request, …>` shares any materialized provider between the guard's endpoint lookup and the `/consent` / `/forget` handlers, with memoized transactional isolation:

- `ProviderAlreadyIsolated: true` — the factory already returns a fresh per-request instance, which `/consent` and `/forget` use directly. MJAPI wires `ResolveProvider: () => CreateIsolatedProvider()` with this flag, so warm-cache beacons create zero instances and cold-cache or transactional requests create exactly **one** independent instance.
- `ProviderAlreadyIsolated: false` (default) — the factory returns a shared provider; `/consent` and `/forget` clone it at most once per request (memoized) when it overrides `CreateIndependentInstance()` (ignoring the throwing base `DatabaseProviderBase.prototype.CreateIndependentInstance`), so entity transactions can never nest into, or swallow writes from, a shared provider.

Every router-owned isolated provider (both `ProviderAlreadyIsolated: true` request providers—linked to `ParentProvider`, defaulting to `Metadata.Provider`—and cloned transactional providers linked to their shared parent) is registered with `CoreVisitorService` (`RegisterOwnedIsolatedProvider`) so transactional visitor methods reuse it without double-cloning and `InvalidateDirectSqlEntityCaches` invalidates the shared parent provider's `RunView` dedup cache and fans out `remote-invalidate` across live `ProviderBase` instances after direct-SQL GDPR anonymization or consent writes. An idempotent teardown hook (`finally` / `res.once('close')`) unregisters and releases every router-owned isolated provider via `ReleaseOwnedIsolatedProvider` (`ReleaseIndependentInstance()` and `DetachInvalidationListeners()`) once the request completes, and post-teardown calls to `ResolveRequestProvider` / `ResolveTransactionalProvider` return `null` so an already-released provider is never returned after response close.

Every database read on these paths is bound to the request provider through `RunView.FromMetadataProvider(provider)`; a supplied provider that cannot run views fails explicitly rather than silently falling back to the process-global provider.

#### Visitor-key minting, bots, and cross-site embeds

A cookie-less request with no request-level or per-event `VisitorKey` receives a newly minted `mj_vid` only when tracking is permitted for its edge jurisdiction (and no `Sec-GPC: 1`) **and** at least one valid event is human traffic. Events are bot-classified *before* minting: requests whose events are all `IsMachineEvent = true` (crawlers, link scanners, headless browsers, CLI clients) get no `mj_vid`, no `Set-Cookie`, and no `visitorKey`, and the ingest worker never auto-creates `MJ: Visitors` rows for machine events. In a mixed batch, the minted key is attached only to the human events.

**`ReturnVisitorKeyInResponse` (default `false`).** A minted key is always delivered as the `HttpOnly` `mj_vid` cookie. Echoing the same value as `visitorKey` in the JSON body would make that `HttpOnly` secret readable from script, so the body echo is off unless a deployment explicitly opts in. Enable it only for cross-site embeds whose browsers block the third-party `mj_vid` cookie; those clients store the value first-party and send it back as `VisitorKey` on later `/events`, `/beacon`, `/consent`, and `/forget` requests (the cookie still takes precedence whenever the browser does send it). Two consequences for such clients:

- `navigator.sendBeacon()` cannot read response bodies, so the request that is expected to mint a key (the first page view, or a first-time `/consent` grant) must use `fetch()`; `sendBeacon()` is fine for later requests that already carry a `VisitorKey`.
- A client-managed fallback key must be deleted from client storage after a successful `/forget`; the server clears only the cookie.

#### Unknown edge jurisdiction (`RequireOptInWhenJurisdictionUnknown`)

The policy is decided from the **edge** `CountryCode` alone (`RequireOptInWhenJurisdictionUnknown && !edge CountryCode`), before any body or persisted jurisdiction fallback, and travels with every event (`RequireOptIn`) to the `engagement.ingest` worker. With an unknown edge country, the worker persists keyed or keyless events only for a visitor whose stored consent is an explicit `Granted` (GPC, denied categories, and erasure still win), never auto-creates a visitor, and `/consent` reports `trackingAllowed: true` only for `Granted` — a body-supplied `JurisdictionCode` / `JurisdictionID` or a previously persisted jurisdiction (e.g. `US`) can never relax it.

#### First-time opt-in (`/consent` key bootstrap)

A new visitor in an opt-in or unknown jurisdiction receives no key from `/events`. When such a visitor explicitly grants consent, `POST /consent` with `TrackingConsentState: 'Granted'` and no cookie / `VisitorKey` mints a fresh key, persists the visitor under it, and sets the `mj_vid` cookie with the router's cookie attributes (plus `visitorKey` in the body only when `ReturnVisitorKeyInResponse` is enabled). The grant is still evaluated first: if `Sec-GPC: 1` or denied consent categories override it, nothing is persisted and no key is minted (`200` with `trackingAllowed: false`).

#### Erasure tombstones (`/forget` vs. buffered events)

An event can be accepted (`202`) and still sit in the in-process buffer, the durable `engagement.ingest` queue, or another replica when `/forget` runs. When `ForgetVisitor` finds no visitor row for a supplied key, it persists a durable erased tombstone `MJ: Visitors` row for that `VisitorKeyHash` (`IsErased = true`, `TrackingConsentState = 'Denied'`, no PII) inside the erasure transaction. Any later worker delivery for the key resolves to the erased tombstone and is dropped instead of auto-creating an active visitor; a creation that races the tombstone loses on `UQ_Visitor_VisitorKeyHash` and adopts the erased row. Conversely, if persisting the tombstone itself loses a `UQ_Visitor_VisitorKeyHash` race to a concurrent `GetOrCreateVisitor` or duplicate `/forget` request, `ForgetVisitor` lets the failed tombstone transaction roll back cleanly first (clearing PostgreSQL `25P02` aborted transaction state), reloads the visitor cluster with `BypassCache: true`, and erases the reloaded cluster, linked engagement events, and widget trails inside a fresh transaction (notifying in-flight privacy trackers for every erased ID). Genuine tombstone save failures where no raced visitor row exists still fail closed (`500`, cookie kept) so the client can retry. Providers without `GetEntityObject` (and erasure by `VisitorID` only) skip the tombstone and return a zero-count success without opening a transaction.

| Router option | Default | Effect |
|---|---|---|
| `CookieSameSite` | `'Lax'` | `SameSite` attribute of `mj_vid` (minting and clearing). `'None'` is required for cross-site embeds and **always forces `Secure`** (browsers reject `SameSite=None` without it), whatever `SecureCookies` says |
| `CookieDomain` | unset | Optional `Domain` attribute (e.g. `.example.com`) |
| `SecureCookies` | `true` | `Secure` attribute (forced on when `CookieSameSite` is `'None'`) |
| `RequireOptInWhenJurisdictionUnknown` | `true` | When the edge supplies no `CountryCode` (no trusted geo header), treat the request as an opt-in jurisdiction: no `mj_vid` is minted on `/events` / `/beacon`, the worker persists events only for an explicit `Granted` visitor, and `/consent` reports `trackingAllowed: true` only for an explicit `Granted` state. Set `false` only when every request is guaranteed to come from a non-opt-in region |
| `ReturnVisitorKeyInResponse` | `false` | Echo a newly minted key as `visitorKey` in `/events`, `/beacon`, and `/consent` JSON responses (cross-site fallback; see above) |
| `TrustProxyHeaders` | `false` | Opt-in to trust 1 reverse-proxy hop for `X-Forwarded-For` and non-Cloudflare edge geo headers (`CloudFront-Viewer-Country`, `X-Vercel-IP-Country`). Fail-closed by default |
| `TrustCloudflareHeaders` | `false` | Opt-in to honor Cloudflare headers (`CF-Connecting-IP` and `CF-IPCountry`) when behind a trusted Cloudflare proxy. Fail-closed by default so spoofed Cloudflare headers cannot bypass IP rate limits or override CloudFront/Vercel geo headers |
| `PreflightAllowedOrigins` | unset | Explicit route-level origin allowlist used to answer header-keyed cross-origin `OPTIONS` preflights (`204` with `Access-Control-Allow-Origin` and `Access-Control-Allow-Credentials: true`) while failing closed (`403 cors_origin_denied`) for all other origins |
| `ProviderAlreadyIsolated` | `false` | `ResolveProvider` already returns a per-request isolated instance; skip the extra `CreateIndependentInstance()` |
| `ParentProvider` | `Metadata.Provider` | Optional shared parent provider linked via `RegisterOwnedIsolatedProvider` when `ProviderAlreadyIsolated` is `true` so direct-SQL mutations invalidate its `RunView` dedup cache |

#### Configuration (`engagementBeacon` in `mj.config.cjs`)

MJAPI mounts the beacon through `MountEngagementBeaconPublicRoute` (`src/coreRoutes.ts`), and `/engagement` is a reserved server-extension root.

```js
module.exports = {
  engagementBeacon: {
    enabled: true,                              // MJ_ENGAGEMENT_BEACON_ENABLED (default true); false skips mounting /engagement
    requireOptInWhenJurisdictionUnknown: true,  // see RequireOptInWhenJurisdictionUnknown above
    cookieSameSite: 'Lax',                      // 'Lax' | 'Strict' | 'None' ('None' forces Secure)
    secureCookies: true,
    cookieDomain: undefined,                    // optional, e.g. '.example.com'
    returnVisitorKeyInResponse: false,          // true only for cross-site embeds that need the JSON key fallback
    trustProxyHeaders: false,                   // true only when terminating traffic behind a trusted L7 reverse proxy
    trustCloudflareHeaders: false,              // true only when terminating traffic behind Cloudflare
    preflightAllowedOrigins: undefined,         // optional string[] for header-keyed credentialed CORS OPTIONS preflights
  },
};
```

`MJ_ENGAGEMENT_BEACON_ENABLED` sets the default for `engagementBeacon.enabled`: unset or blank leaves it on, and a falsy value (`false`, `0`, `no`, `off`) turns it off. An explicit `engagementBeacon.enabled` in `mj.config.cjs` always overrides the variable. Every request is still gated fail-closed by an Active `MJ: Public Endpoints` row. The schema lives in `src/engagementBeaconConfigUnits.ts` (`EngagementBeaconSchema`).

## Comment Thread Agent Invocation (`CommentAgentResolver`)

`src/resolvers/CommentAgentResolver.ts` exposes the **`InvokeAgentInCommentThread`** GraphQL mutation (`InvokeAgentInCommentThreadPayload`) so `@Agent` mentions inside record comment threads, MJ Docs, MJ Sheets, and MJ Slides execute asynchronously:

- **Fire-and-forget execution**: Returns immediately while running `AgentRunner` in the background with a live heartbeat via `StartLivenessPulse` (`FireAndForgetHeartbeat.ts`) and `AgentRunStatusPublisher`.
- **Modes & anchors**: Supports `CommentAgentMode` (`'suggest' | 'edit' | 'comment'`) and `CommentAnchorType` derived directly from `MJConversationEntity['AnchorType']`, enforcing `RefuseScopeLimitedPrincipals`, artifact permissions (`ArtifactPermissionEngine`), and field-level security (`ProjectEntityValuesForUser`).

## Related Guides

- [Transport Layer Architecture Guide](../../guides/TRANSPORT_LAYER_ARCHITECTURE_GUIDE.md)
- [Server Extensions Guide](../../guides/SERVER_EXTENSIONS_GUIDE.md)
- [Server Scaling & Broadcast Architecture](../../guides/SERVER_SCALING_AND_BROADCAST_ARCHITECTURE.md)
- [Anchored Conversations & Record Comments Guide](../../guides/ANCHORED_CONVERSATIONS_AND_RECORD_COMMENTS_GUIDE.md)
- [MJ Docs, Comments & Notes Guide](../../guides/MJ_DOCS_COMMENTS_AND_NOTES_GUIDE.md)
- [Docs, Slides & Sheets Architecture](../../guides/DOCS_SLIDES_SHEETS_ARCHITECTURE.md)
- [Field-Level Security Guide](../../guides/FIELD_LEVEL_SECURITY_GUIDE.md)

## Contributing

See the [MemberJunction Contributing Guide](../../CONTRIBUTING.md) for development setup and guidelines.
