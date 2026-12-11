# MemberJunction Shareable Telemetry Schema Specification

- **Document Version:** 1.0.0
- **Status:** Normative Specification (PR #6420)
- **Target Audience:** Security Auditors, System Administrators, Framework Engineers, and AI Subagents
- **Companion Architecture Document:** [plans/mj-health-signals-and-openapp-live-probes.md](file:///Users/amith/Dropbox/develop/MJ-factory-builder/plans/mj-health-signals-and-openapp-live-probes.md)

---

## 1. Overview & Privacy Principles

This document specifies the exact, normative schema for data that can be packaged and shared outside an individual MemberJunction (MJ) deployment boundary.

In MemberJunction, **privacy is guaranteed by architecture, not by policy**. The system does not rely on post-hoc redaction filters, heuristic regexes, or LLM-based sanitizers. Instead, the data types and schema domain are structurally constrained so that personally identifiable information (PII), customer business data, free-text inputs, and conversation contents **have nowhere to live in a typed payload**.

### Core Guarantees

1. **Zero Content Transmission:** Prompt text, LLM completions, action inputs/outputs, and user messages are structurally excluded.
2. **Zero Personal Identifiers:** User IDs, full names, email addresses, IP addresses, and user session tokens are strictly absent.
3. **Zero Record Primary Keys:** Business record primary keys (`RecordID`), customer transaction IDs, and entity row identifiers cannot be represented in shareable payloads.
4. **Coarse Temporal Granularity:** High-resolution timestamps are forbidden; temporal observations are grouped into minimum one-minute intervals (`date_bucket`).
5. **Radical Transparency:** An administrator can see the complete package that the next send would send before consent is given (§6.2). The preview sends nothing. Each delivery attempt writes one row to the local table `__mj.TelemetryAuditLog`, which no user can change or delete (§6.3).

---

## 2. Consent Tiers & Data Boundaries

Telemetry sharing is governed by an explicit four-tier consent hierarchy. The default setting across all unmanaged and self-hosted environments is **Tier 0 (`Off`)**.

```mermaid
stateDiagram-v2
    [*] --> Tier0: Default Initial State
    Tier0: Tier 0 - Off (Zero Data Leaves the Deployment)
    Tier1: Tier 1 - HealthOnly (Signals, Watermarks, Versions, DB Platform)
    Tier2: Tier 2 - HealthAndAggregatedUsage (Tier 1 + Rollups, Latencies, Tokens, Ratings)
    Tier3: Tier 3 - HealthAndMetadataEvents (Tier 2 + Un-Rolled Event Streams with Ephemeral IDs)

    Tier0 --> Tier1: Explicit Admin Opt-In
    Tier1 --> Tier2: Explicit Admin Opt-In
    Tier2 --> Tier3: Explicit Admin Opt-In (Advanced)
    Tier3 --> Tier0: Immediate Revocation
    Tier2 --> Tier0: Immediate Revocation
    Tier1 --> Tier0: Immediate Revocation
```

| Consent Tier | Permitted Data Categories | Strictly Forbidden Data | Default State |
|---|---|---|---|
| **Tier 0: `Off`** | **None.** Zero network traffic, zero packaging, zero background transmission. | All telemetry data. | **Default across all installations.** |
| **Tier 1: `HealthOnly`** | • `InstallProfile` (MJ core version, database engine, OS family)<br/>• `HealthSignals` (Rollup status `GREEN`/`YELLOW`/`RED`, signal codes, numeric latency metrics, pre-defined error classes) | Any usage statistics, execution counts, agent identifiers, prompt identifiers, user counts, or entity metrics. | Opt-in |
| **Tier 2: `HealthAndAggregatedUsage`** *(Primary Sharing Mode)* | • All Tier 1 data<br/>• Aggregated daily rollups of `AIAgents`, `AIPrompts`, `Actions`<br/>• Latency distributions (p50, p95, p99 percentiles)<br/>• Total token counts (input/output)<br/>• Aggregated rating averages (1–5 scale)<br/>• `FeatureAdoption` counts (k-anonymity enforced, min 5 users) | Raw event streams, individual request timings, correlation timestamps, any free-text strings, any record primary keys. | Opt-in |
| **Tier 3: `HealthAndMetadataEvents`** *(Advanced Operational Mode)* | • All Tier 2 data<br/>• Un-rolled individual event records for `AIAgents`, `AIPrompts`, and `Actions`<br/>• Minute-bucketed execution timestamps<br/>• Per-event metadata tuples (e.g. AgentID + ModelID + ErrorClass)<br/>• **Ephemeral per-payload `EventID`s only** | Local database run primary keys (`AIAgentRun.ID`), conversation IDs, user IDs, parameter values, error message strings. | Opt-in (Separate explicit confirmation required) |

---

## 3. Telemetry Field Type DSL Specification

The schema definition language is defined in `@memberjunction/telemetry/src/schema.ts`. Every field declared in a shareable provider must match one of the following closed types:

```typescript
export type TelemetryFieldType =
  | { kind: 'count' }                                       // Non-negative integer (e.g., 0, 1, 42)
  | { kind: 'duration_ms' }                                 // Non-negative number in milliseconds
  | { kind: 'tokens' }                                      // Non-negative integer token tally
  | { kind: 'rating'; min: number; max: number }            // Bounded numeric score (e.g., 1.0 to 5.0)
  | { kind: 'percentile'; buckets: readonly number[] }      // Distribution percentiles (e.g., [50, 95, 99])
  | { kind: 'enum'; values: readonly string[] }             // Compile-time static string literal union
  | { kind: 'metadata_uuid'; entity: SafeEntityType }       // UUID pointing strictly to SafeEntityType
  | { kind: 'histogram'; bucketKey: SafeBucketKey }         // Pre-defined categorical distribution
  | { kind: 'date_bucket'; granularity: 'minute' | 'hour' | 'day' } // Bucketed ISO calendar boundary
  | { kind: 'boolean' }                                     // Binary state (true / false)
  | { kind: 'version_string' };                             // SemVer string matching /^\d+\.\d+\.\d+/
```

### Architectural Omissions (Why Certain Types Do Not Exist)

The exclusion of certain primitive types is the foundation of the privacy architecture:

1. **No `string` Shape:**
   - Free-form text fields are completely omitted from the DSL.
   - Text classifications must use `{ kind: 'enum'; values: [...] }` with values declared at compile time, or `{ kind: 'version_string' }` constrained by a SemVer regular expression.
   - It is impossible for a provider to declare a field for user names, emails, prompt text, or raw error messages.
2. **No Raw `timestamp` Shape:**
   - Sub-second or microsecond timestamps can be correlated with server access logs, network captures, or concurrent user activity to de-anonymize actors.
   - Time is represented solely as `{ kind: 'date_bucket' }` with a minimum granularity of one minute (`'minute'`, `'hour'`, or `'day'`).
3. **No Generic `uuid` Shape:**
   - Unconstrained UUID fields could inadvertently capture user IDs, session tokens, or business record keys.
   - The only UUID type permitted is `{ kind: 'metadata_uuid'; entity: SafeEntityType }`, which enforces validation against the metadata allowlist.

---

## 4. Entity Allowlist & Exclusions

### 4.1 The `SafeEntityType` Allowlist

The `metadata_uuid` type is restricted to the following closed set of configuration artifacts:

```typescript
export type SafeEntityType =
  | 'Entity'            // Core or OpenApp entity metadata definitions
  | 'AIAgent'           // First-party AI Agent metadata definitions
  | 'AIAgentType'       // Architectural agent classification (e.g. Loop, Flow, Harness)
  | 'AIPrompt'          // First-party Prompt template configuration metadata
  | 'AIModel'           // LLM / Embedding model registration (e.g. Gemini 3.8 Flash, GPT-6.1 Sol, Claude Sonnet 5)
  | 'AIVendor'          // Model provider registration (e.g. Google, OpenAI, Anthropic)
  | 'AIConfiguration'   // Shared model configuration preset metadata
  | 'Action'            // Registered MJ Action metadata definition
  | 'Query'             // Saved catalog Query metadata definition (never parameter values or ad-hoc SQL)
  | 'Application'       // Registered Explorer Application metadata definition
  | 'OpenApp'           // Installed OpenApp catalog definition
  | 'Dashboard'         // Registered Dashboard metadata definition
  | 'Integration'       // Connector (integration) definition
  | 'IntegrationObject' // Object a connector declares (e.g. Contacts, Invoices)
  | 'IntegrationObjectField'; // Field a connector declares on one of its objects
```

Every entity in `SafeEntityType` represents an immutable configuration definition shipped with the platform or established during system provisioning.

### 4.2 Explicitly Excluded Entity Classes

The following entity types are **strictly excluded** from the allowlist. Any provider attempting to declare a reference to them will fail compile-time TypeScript checks and fail the CI allowlist gate:

| Excluded Entity Category | Concrete Entities (Non-Exhaustive) | Rationale for Exclusion |
|---|---|---|
| **Identity & Users** | `User`, `UserRole`, `UserView`, `UserSetting`, `UserFavorite` | Direct PII; exposes individual humans and user activities. |
| **Conversations & Chat** | `Conversation`, `ConversationDetail`, `ConversationArtifact` | Contains user prompt text, model responses, and message histories. |
| **Execution Runs** | `AIAgentRun`, `AIPromptRun`, `ActionExecutionLog` | Dynamic transactional instances containing runtime variables and parameter bindings. |
| **Customer Records** | All domain entity tables (e.g. `Account`, `Contact`, `Invoice`, `Member`) | Proprietary business data. |
| **Search & Ad-Hoc Filter Text** | `UserSearchHistory`, `AuditLog`, ad-hoc `RunView.ExtraFilter` / query params | May contain sensitive member names, search terms, or filtered entity values. |

---

## 5. Canonical Schemas

Below are the canonical JSON schemas generated from the compile-time DSL.

### 5.1 `InstallProfile` Schema

Emitted in Tiers 1, 2, and 3 to describe deployment topology.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "InstallProfile",
  "type": "object",
  "required": ["InstallID", "MJVersion", "DatabasePlatform", "OSPlatform", "NodeVersion"],
  "additionalProperties": false,
  "properties": {
    "InstallID": {
      "type": "string",
      "format": "uuid",
      "description": "Opaque UUID minted once at initial installation. Never derived from tenant identity."
    },
    "FriendlyLabel": {
      "type": "string",
      "maxLength": 200,
      "description": "Optional administrator-designated label. Emitted ONLY if ShareFriendlyLabel is true."
    },
    "MJVersion": {
      "type": "string",
      "pattern": "^\\d+\\.\\d+\\.\\d+",
      "description": "Installed @memberjunction/core semantic version."
    },
    "DatabasePlatform": {
      "type": "string",
      "enum": ["sqlserver", "postgresql"]
    },
    "OSPlatform": {
      "type": "string",
      "enum": ["linux", "darwin", "win32"]
    },
    "NodeVersion": {
      "type": "string",
      "pattern": "^v\\d+\\.\\d+\\.\\d+"
    },
    "CloudProvider": {
      "type": "string",
      "enum": ["aws", "azure", "gcp", "self-hosted", "unknown"]
    }
  }
}
```

### 5.2 `HealthSignals` Schema

Emitted in Tiers 1, 2, and 3 to report operational integrity.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "HealthSignals",
  "type": "object",
  "required": ["OverallStatus", "EvaluatedAtBucket", "SummaryCounts", "Signals"],
  "additionalProperties": false,
  "properties": {
    "OverallStatus": {
      "type": "string",
      "enum": ["GREEN", "YELLOW", "RED"]
    },
    "EvaluatedAtBucket": {
      "type": "string",
      "format": "date-time",
      "description": "ISO-8601 timestamp truncated to the nearest minute boundary."
    },
    "SummaryCounts": {
      "type": "object",
      "required": ["Green", "Yellow", "Red"],
      "additionalProperties": false,
      "properties": {
        "Green": { "type": "integer", "minimum": 0 },
        "Yellow": { "type": "integer", "minimum": 0 },
        "Red": { "type": "integer", "minimum": 0 }
      }
    },
    "Signals": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["Code", "Layer", "Status", "DurationMs"],
        "additionalProperties": false,
        "properties": {
          "Code": {
            "type": "string",
            "pattern": "^[A-Z0-9_]+(\\.[A-Z0-9_]+)+$"
          },
          "Layer": {
            "type": "string",
            "enum": ["core", "open-app", "server-extension", "connector", "live-test"]
          },
          "Status": {
            "type": "string",
            "enum": ["GREEN", "YELLOW", "RED"]
          },
          "DurationMs": {
            "type": "number",
            "minimum": 0
          },
          "ErrorClass": {
            "type": "string",
            "enum": [
              "none",
              "connection_timeout",
              "pool_exhaustion",
              "schema_version_drift",
              "metadata_desync",
              "rate_limit_exceeded",
              "auth_failure",
              "rls_check_failure",
              "event_loop_lag_critical",
              "unhandled_probe_exception"
            ]
          }
        }
      }
    }
  }
}
```

### 5.3 `AIAgents` Schema (Aggregated & Raw)

#### Aggregated Mode (Tier 2 & Tier 3)
```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "AIAgentsAggregated",
  "type": "array",
  "items": {
    "type": "object",
    "required": [
      "AgentID", "AgentTypeID", "DayUTC", "RunCount", "SuccessCount", "FailureCount",
      "LatencyP50Ms", "LatencyP95Ms", "LatencyP99Ms", "InputTokens", "OutputTokens"
    ],
    "additionalProperties": false,
    "properties": {
      "AgentID": { "type": "string", "format": "uuid" },
      "AgentTypeID": { "type": "string", "format": "uuid" },
      "DayUTC": { "type": "string", "format": "date" },
      "RunCount": { "type": "integer", "minimum": 0 },
      "SuccessCount": { "type": "integer", "minimum": 0 },
      "FailureCount": { "type": "integer", "minimum": 0 },
      "LatencyP50Ms": { "type": "number", "minimum": 0 },
      "LatencyP95Ms": { "type": "number", "minimum": 0 },
      "LatencyP99Ms": { "type": "number", "minimum": 0 },
      "InputTokens": { "type": "integer", "minimum": 0 },
      "OutputTokens": { "type": "integer", "minimum": 0 },
      "AverageRating": { "type": "number", "minimum": 1.0, "maximum": 5.0 },
      "ErrorsByClass": {
        "type": "object",
        "additionalProperties": { "type": "integer", "minimum": 0 }
      }
    }
  }
}
```

#### Raw Events Mode (Tier 3 Only)
```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "AIAgentsRaw",
  "type": "array",
  "items": {
    "type": "object",
    "required": [
      "EventID", "AgentID", "AgentTypeID", "ModelID", "VendorID",
      "StartedAtBucket", "LatencyMs", "InputTokens", "OutputTokens", "Status"
    ],
    "additionalProperties": false,
    "properties": {
      "EventID": {
        "type": "string",
        "format": "uuid",
        "description": "Freshly minted ephemeral UUID. Never equals AIAgentRun.ID."
      },
      "AgentID": { "type": "string", "format": "uuid" },
      "AgentTypeID": { "type": "string", "format": "uuid" },
      "ModelID": { "type": "string", "format": "uuid" },
      "VendorID": { "type": "string", "format": "uuid" },
      "StartedAtBucket": {
        "type": "string",
        "format": "date-time",
        "description": "Truncated to 1-minute boundary."
      },
      "LatencyMs": { "type": "number", "minimum": 0 },
      "InputTokens": { "type": "integer", "minimum": 0 },
      "OutputTokens": { "type": "integer", "minimum": 0 },
      "Status": { "type": "string", "enum": ["success", "failure", "timeout"] },
      "ErrorClass": {
        "type": "string",
        "enum": ["model_timeout", "rate_limit", "context_window_exceeded", "tool_validation_failed", "internal_error"]
      },
      "UserRating": { "type": "number", "minimum": 1.0, "maximum": 5.0 }
    }
  }
}
```

### 5.4 `AIPrompts` Schema (Aggregated)

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "AIPromptsAggregated",
  "type": "array",
  "items": {
    "type": "object",
    "required": ["PromptID", "ModelID", "DayUTC", "ExecutionCount", "LatencyP50Ms", "InputTokens", "OutputTokens"],
    "additionalProperties": false,
    "properties": {
      "PromptID": { "type": "string", "format": "uuid" },
      "ModelID": { "type": "string", "format": "uuid" },
      "DayUTC": { "type": "string", "format": "date" },
      "ExecutionCount": { "type": "integer", "minimum": 0 },
      "SuccessCount": { "type": "integer", "minimum": 0 },
      "LatencyP50Ms": { "type": "number", "minimum": 0 },
      "LatencyP95Ms": { "type": "number", "minimum": 0 },
      "InputTokens": { "type": "integer", "minimum": 0 },
      "OutputTokens": { "type": "integer", "minimum": 0 }
    }
  }
}
```

### 5.5 `Actions` Schema (Aggregated)

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "ActionsAggregated",
  "type": "array",
  "items": {
    "type": "object",
    "required": ["ActionID", "DayUTC", "InvocationCount", "SuccessCount", "FailureCount", "LatencyP50Ms"],
    "additionalProperties": false,
    "properties": {
      "ActionID": { "type": "string", "format": "uuid" },
      "DayUTC": { "type": "string", "format": "date" },
      "InvocationCount": { "type": "integer", "minimum": 0 },
      "SuccessCount": { "type": "integer", "minimum": 0 },
      "FailureCount": { "type": "integer", "minimum": 0 },
      "LatencyP50Ms": { "type": "number", "minimum": 0 },
      "LatencyP95Ms": { "type": "number", "minimum": 0 }
    }
  }
}
```

### 5.6 `FeatureAdoption` Schema (Aggregated, k-Anonymity Enforced)

Tracks platform capability utilization without identifying individual users or schemas:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "FeatureAdoption",
  "type": "object",
  "required": ["DayUTC", "ActiveUserCountBucket", "ResourceInteractions", "ScrubbedRouteInteractions"],
  "additionalProperties": false,
  "properties": {
    "DayUTC": { "type": "string", "format": "date" },
    "ActiveUserCountBucket": {
      "type": "string",
      "enum": ["1-4", "5-10", "11-50", "51-250", "251-1000", "1000+"],
      "description": "k-anonymity gate: if active users < 5, detailed route statistics are suppressed."
    },
    "ResourceInteractions": {
      "type": "object",
      "required": ["RecordViews", "QueryExecutions", "DashboardOpens", "SearchCount"],
      "additionalProperties": false,
      "properties": {
        "RecordViews": { "type": "integer", "minimum": 0 },
        "QueryExecutions": { "type": "integer", "minimum": 0 },
        "DashboardOpens": { "type": "integer", "minimum": 0 },
        "SearchCount": { "type": "integer", "minimum": 0 }
      }
    },
    "ScrubbedRouteInteractions": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["RouteTemplate", "OpenCount"],
        "additionalProperties": false,
        "properties": {
          "RouteTemplate": {
            "type": "string",
            "enum": [
              "app/:appName/record/:entityName/:recordId",
              "resource/record/:entityName/:recordId",
              "resource/view/:viewId",
              "resource/dashboard/:dashboardId",
              "resource/search/:searchInput",
              "unknown"
            ]
          },
          "OpenCount": { "type": "integer", "minimum": 0 }
        }
      }
    }
  }
}
```

### 5.7 `ServerMetrics` Schema

Emitted to track host runtime health.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "ServerMetrics",
  "type": "object",
  "required": ["WindowStartBucket", "WindowEndBucket", "HttpRequests", "GraphQLExecutions", "EventLoopLagP99Ms"],
  "additionalProperties": false,
  "properties": {
    "WindowStartBucket": { "type": "string", "format": "date-time" },
    "WindowEndBucket": { "type": "string", "format": "date-time" },
    "HttpRequests": {
      "type": "object",
      "required": ["TotalCount", "DurationP50Ms", "DurationP95Ms", "ErrorCount"],
      "additionalProperties": false,
      "properties": {
        "TotalCount": { "type": "integer", "minimum": 0 },
        "DurationP50Ms": { "type": "number", "minimum": 0 },
        "DurationP95Ms": { "type": "number", "minimum": 0 },
        "ErrorCount": { "type": "integer", "minimum": 0 }
      }
    },
    "GraphQLExecutions": {
      "type": "object",
      "required": ["TotalCount", "DurationP50Ms", "DurationP95Ms"],
      "additionalProperties": false,
      "properties": {
        "TotalCount": { "type": "integer", "minimum": 0 },
        "DurationP50Ms": { "type": "number", "minimum": 0 },
        "DurationP95Ms": { "type": "number", "minimum": 0 }
      }
    },
    "EventLoopLagP99Ms": {
      "type": "number",
      "minimum": 0,
      "description": "99th percentile Node.js event loop delay over the window."
    },
    "MemoryHeapUsedBytes": { "type": "integer", "minimum": 0 },
    "DbPoolActiveConnections": { "type": "integer", "minimum": 0 }
  }
}
```

### 5.8 Connector runs (`ConnectorRuns` Section)

The `ConnectorRuns` section tells how connector sync runs work on an install. It does not contain the run summary (`CompanyIntegrationRun.AnalyticsJSON`). The summary stays on the install. The section contains rows that the share layer makes from the summary.

The provider is `ConnectorRunsTelemetryProvider`. The tables are `CONNECTOR_RUN_TABLES` in `packages/Integration/engine/src/telemetry/ConnectorRunShareRows.ts`. The section has schema version 1.

#### Consent

| Tier | What the send job does |
|---|---|
| `Off` | Nothing. The send job builds no package and makes no network call. The `Telemetry Share` scheduled job is `Disabled`. |
| `HealthOnly` | Sends the health sections. It does not send `ConnectorRuns`. |
| `HealthAndAggregatedUsage` | Also sends `ConnectorRuns`. This is the lowest tier that sends this section. |
| `HealthAndMetadataEvents` | Also sends `ConnectorRuns`. |

- `Off` is the default. An install starts at `Off`.
- An administrator selects the tier on the "Telemetry sharing" page in Admin > Monitoring. A tier other than `Off` sets the `Telemetry Share` job to `Active`. `Off` sets it to `Disabled`. The tier and the job status are saved in one transaction. `ConsentChangedByUserID` holds the user who chose the tier.
- When the environment variable `MJ_TELEMETRY_SHARE_TIER` is set, it gives the tier, and the tier cannot be set on the install. `MJ_TELEMETRY_INSTALL_ID` and `MJ_TELEMETRY_SIGNING_KEY` must then also be set. At server start, the server saves that tier on the config row and sets the `Telemetry Share` job to match it, as the system user.
- When the `MJ_TELEMETRY_*` environment variables are removed, the config row keeps the last tier they gave and the job status. The install is then managed on the install, from that tier. To withdraw consent, set `MJ_TELEMETRY_SHARE_TIER=Off`.
- Sending starts at consent time. When the tier rises (also from `Off`), each section that the new tier includes and the old tier did not starts at the time of the change. The core health and usage data is sent as whole UTC days, so it starts at the next UTC day. Runs recorded before the change are not sent.

#### Which runs are included

- The send job runs each hour. Each package covers one window. The window ends at the start of the current UTC hour. It starts at the watermark of the section: the end of the last window that was queued, or the consent time (see "Consent"). A section that the tier includes but that has no watermark (for example, a provider that an upgrade adds) starts when the send job first builds it. The send job saves that watermark before it builds the window. A watermark never moves backward.
- A run is included when all of these are true:
  - It has a summary (`AnalyticsJSON` is not null).
  - Its status is `Success`, `Failed` or `Cancelled`.
  - Its end time is in the window: at or after the window start, and before the window end.
- The runs are taken oldest first. One window holds a maximum of 5,000 runs. The other runs of that window are not sent.
- A run is left out when:
  - its connector version is not known,
  - its company integration or its start time is not found,
  - its summary cannot be read or does not have the expected shape, or
  - any one of its rows fails its table schema.
- When a run is left out, none of its rows is sent. A part of a run is never sent.

#### Rules for the values

- `RunNumber` is a number from 1 in each package. It links the `Objects` and `MissingFields` rows to their `Runs` row. It is not the ID of the run record. A run that is left out takes no number.
- The start time is sent only as its hour (`StartHour`). The exact start time and the end time are not sent.
- The section holds no names, no error text, no URLs, no record IDs and no query text.
- An ID is sent only for a metadata row that the connector declares (`MetadataSource` is `Declared`). These IDs are the same on every install.
  - An object without a declared row gets no `Objects` row and is not counted in `ObjectCount`. It is counted only in `UndeclaredObjectCount`.
  - A field without a declared row is counted only in `UndeclaredFieldCount`. It gets no `MissingFields` row.
- `ResponseTimeP50Ms` and `ResponseTimeP95Ms` are 0 when the run made no HTTP calls.
- `FailureCause` is `none` when the run or object had no failure. `Trigger` is `Unknown` when the run did not record a trigger. `PagingType` is `Unknown` when the object does not declare one of the other values.
- `DurationMs` of a run is its end time minus its start time.
- `ConnectorVersion` holds only the major.minor.patch part of the version. A prerelease or build part (for example `-acme.1` or `+build.5`) is not sent, because it can carry a name. A run whose version has no major.minor.patch part is left out.

#### `Runs` table

One row for each run.

| Field | Kind | Type |
|---|---|---|
| `RunNumber` | `count` | |
| `IntegrationID` | `metadata_uuid` | `Integration` |
| `ConnectorVersion` | `version_string` | |
| `MJVersion` | `version_string` | |
| `DatabaseType` | `enum` | `SQLServer`, `PostgreSQL` |
| `StartHour` | `date_bucket` | granularity `hour` |
| `Trigger` | `enum` | `Scheduled`, `Manual`, `Webhook`, `Unknown` |
| `Status` | `enum` | `Success`, `Failed`, `Cancelled` |
| `DurationMs` | `duration_ms` | |
| `HTTPCalls` | `count` | |
| `Retries` | `count` | |
| `RateLimitHits` | `count` | |
| `RetryAfterSeen` | `count` | |
| `AuthFailures` | `count` | |
| `ResponseTimeP50Ms` | `duration_ms` | |
| `ResponseTimeP95Ms` | `duration_ms` | |
| `StatusCodes` | `histogram` | bucket key `status_code` |
| `FailureCause` | `enum` | `credential`, `vendor`, `configuration`, `platform`, `connector`, `unknown`, `none` |
| `ObjectCount` | `count` | |
| `UndeclaredObjectCount` | `count` | |
| `UndeclaredFieldCount` | `count` | |

#### `Objects` table

One row for each result of a declared object in a run. An object that a run pulls and pushes has two rows.

| Field | Kind | Type |
|---|---|---|
| `RunNumber` | `count` | |
| `IntegrationObjectID` | `metadata_uuid` | `IntegrationObject` |
| `PagingType` | `enum` | `Cursor`, `None`, `Offset`, `PageNumber`, `Unknown` |
| `Mode` | `enum` | `Full`, `Incremental` |
| `Direction` | `enum` | `Pull`, `Push` |
| `DurationMs` | `duration_ms` | |
| `RecordsCreated` | `count` | |
| `RecordsUpdated` | `count` | |
| `RecordsDeleted` | `count` | |
| `RecordsSkipped` | `count` | |
| `RecordsErrored` | `count` | |
| `Incomplete` | `boolean` | |
| `ErrorClasses` | `histogram` | bucket key `error_class` |
| `FailureCause` | `enum` | `credential`, `vendor`, `configuration`, `platform`, `connector`, `unknown`, `none` |

#### `MissingFields` table

One row for each declared field that a run did not see on an object it pulled. A run records missing fields for an object only when it read records of that object and saw fewer than 10,000 field names.

| Field | Kind | Type |
|---|---|---|
| `RunNumber` | `count` | |
| `IntegrationObjectID` | `metadata_uuid` | `IntegrationObject` |
| `IntegrationObjectFieldID` | `metadata_uuid` | `IntegrationObjectField` |

---

## 6. Verification & Auditing Mechanics

Security auditors and deployment engineers have multiple deterministic mechanisms to verify compliance before and during operation.

### 6.1 Schema Allowlist Checks

Three checks keep each shared value inside its declared schema:

1. **Unit tests.** `packages/Health/src/__tests__/telemetry/TelemetrySchemaDsl.test.ts` and `packages/Integration/engine/src/__tests__/ConnectorRunShareRows.test.ts` run `CheckTelemetrySchemaAllowlist` (from `@memberjunction/health`) on the shared schemas. A violation fails the test run.
2. **Package build.** Before a payload provider (a subclass of `BaseTelemetryPayloadProvider`) collects rows, `ShareLayerPackager` runs `AssertTelemetrySchemaAllowlist` on each of its tables. A table that fails stops the build, so no package is queued. Each row is then checked with `ValidateTelemetryRecord`. A row that fails is not sent and is counted in `DroppedRowCount`.
3. **Send time.** Before the send job signs a queued package, it checks the package again (`CheckStoredPackage`). The JSON must match the SHA-256 stored on the queue row, the package tier must be the tier of the queue row, and each part must pass the schema it was built with. A package that fails gets the status `DeadLetter` and is not sent.

`CheckTelemetrySchemaAllowlist` refuses:

- a field name that contains, in any casing, one of the `FORBIDDEN_FIELD_NAME_SUBSTRINGS`: `content`, `prompttext`, `completiontext`, `text`, `message`, `body`, `user`, `conversation`, `email`, `secret`, `token`, `password`, `recordid`, `primaryvalue`, `ipaddress`, `clientip`, or a standalone `ip`. A `tokens` field whose name ends in `Tokens` or `TokenCount` may contain `token`.
- a field name longer than 256 characters.
- a `metadata_uuid` field whose entity is not in `SafeEntityType`.
- a `histogram` field whose bucket key is not in `SafeBucketKey`.

### 6.2 Preview Before Consent

An administrator can see the package that the next send would send, before a tier is saved:

- In MJ Explorer, open the "Telemetry sharing" page in Admin > Monitoring, select a tier and click **Preview**. The page shows the row count of each section and the package JSON. The Health Observatory and the Connector analytics page show the same preview.
- These pages call the `Health.PreviewSharePackage` remote operation (`HealthPreviewSharePackageOperation` in `@memberjunction/health`). It builds the package with `ShareLayerPackager.Instance.BuildPackageWithSectionsAsync`, with the same window end (the start of the current UTC hour) and the same user (the system user) as the send job. It starts from the stored watermarks. Each section that the selected tier includes and the saved tier does not starts at the preview time (the core data at the next UTC day), as it will after consent. A section with no watermark starts at the preview time. A stored watermark never moves backward, and the preview saves no watermark. It does not sign the package, does not queue it and makes no network call.
- The operation is allowed for an Owner user and for a user who has the `Diagnostics: Run Sessions`, `System Administrator` or `Telemetry: Manage Consent` authorization.

### 6.3 Local Audit Log (`__mj.TelemetryAuditLog`)

Each delivery attempt writes one row to `__mj.TelemetryAuditLog` (entity `MJ: Telemetry Audit Logs`):

```sql
SELECT
    ID,
    OutboundQueueID,
    SinkKey,
    ConsentTier,
    PayloadHash,
    ManifestJSON,
    DispatchedAt,
    StatusCode,
    Success
FROM __mj.TelemetryAuditLog
ORDER BY DispatchedAt DESC;
```

- `PayloadHash` is the SHA-256 of the package JSON. The package is in `__mj.TelemetryOutboundQueue.PayloadJSON`, on the queue row that `OutboundQueueID` names.
- `ManifestJSON` holds the consent tier and the row counts of the package: `HealthSignals`, `AggregatedUsage`, `FeatureUsage`, and one count for each provider section in `Sections`. It holds no row values.
- `StatusCode` is the HTTP status that the receiver gave. `Success` tells whether the receiver accepted the package.

### 6.4 Telemetry Tables and Receiver Address

- Only the server's own telemetry code writes the four telemetry tables (`TelemetryConfig`, `TelemetryWatermark`, `TelemetryOutboundQueue` and `TelemetryAuditLog`), as the system user. The server entity classes in `@memberjunction/core-entities-server` refuse a create, update or delete by any other user.
- No user can update or delete an audit row. This includes the system user.
- Only one `TelemetryConfig` row can exist.
- The `UI` role cannot read the config, queue or audit log rows. The consent page gets the consent state and the queue counts through the `Telemetry.GetConsent` remote operation, which reads as the system user after it checks the caller.
- The receiver address is `TelemetryConfig.EndpointURL`, or the environment variable `MJ_TELEMETRY_ENDPOINT_URL` when it is set. The address must be `https`. `http` is allowed only for `localhost`, `127.0.0.1` and `::1`. With any other address, the send job sends nothing.
