# @memberjunction/integration-engine

MemberJunction Integration Engine — orchestration, field mapping, and connector framework for synchronizing external systems with MJ entities.

## Architecture

The integration engine follows a pipeline architecture:

```
External System → Connector → FieldMappingEngine → MatchEngine → MJ Entity Persistence
```

### Core Components

| Component | Responsibility |
|-----------|---------------|
| `BaseIntegrationConnector` | Abstract base for external system connectors |
| `ConnectorFactory` | Resolves connector instances via MJGlobal.ClassFactory |
| `FieldMappingEngine` | Applies field-level transformations from external→MJ fields |
| `MatchEngine` | Determines Create/Update/Delete/Skip for each record |
| `WatermarkService` | Manages incremental sync watermarks |
| `IntegrationOrchestrator` | Top-level coordinator that runs end-to-end sync |

### Field mapping — the shared transform engine

`FieldMappingEngine` owns only the **integration-specific** concerns: source flattening, field-map
iteration, and unmapped-field overflow capture. The actual per-value transform pipeline
(`direct` / `regex` / `split` / `combine` / `lookup` / `format` / `coerce` / `substring` / `custom`) is
**not** implemented here — it's the shared `FieldTransformEngine` in
[`@memberjunction/global`](../../MJGlobal/README.md#field-rules-engine), so integration sync and the
rules-based bulk-update tool run the *exact same* transform implementation (fix or extend a transform
once, everywhere benefits).

Integration is the right home **when the other side is a live external system** — it owns the protocol,
auth, discovery, match resolution, sync direction, watermarks, and dead-lettering, and borrows the
shared engine only for the field transforms. When *both* sides are MJ data (updating an entity from its
own fields / related entities / provided context), use
[`EntityFieldRules`](../../MJCore/README.md#entity-field-rules) in `@memberjunction/core` instead — same
engine underneath, metadata-aware on top.

## Quick Start

```typescript
import { IntegrationOrchestrator } from '@memberjunction/integration-engine';

const orchestrator = new IntegrationOrchestrator();
const result = await orchestrator.RunSync(companyIntegrationID, contextUser, 'Manual');

console.log(`Processed: ${result.RecordsProcessed}`);
console.log(`Created: ${result.RecordsCreated}, Updated: ${result.RecordsUpdated}`);
console.log(`Errors: ${result.RecordsErrored}`);
```

## Creating a Custom Connector

```typescript
import { RegisterClass } from '@memberjunction/global';
import {
  BaseIntegrationConnector,
  ConnectionTestResult,
  ExternalObjectSchema,
  ExternalFieldSchema,
  FetchContext,
  FetchBatchResult,
} from '@memberjunction/integration-engine';

@RegisterClass(BaseIntegrationConnector, 'HubSpotConnector')
export class HubSpotConnector extends BaseIntegrationConnector {
  async TestConnection(companyIntegration, contextUser): Promise<ConnectionTestResult> {
    // Test HubSpot API connectivity
  }

  async DiscoverObjects(companyIntegration, contextUser): Promise<ExternalObjectSchema[]> {
    // Return available HubSpot objects (Contacts, Companies, Deals, etc.)
  }

  async DiscoverFields(companyIntegration, objectName, contextUser): Promise<ExternalFieldSchema[]> {
    // Return fields for a specific HubSpot object
  }

  async FetchChanges(ctx: FetchContext): Promise<FetchBatchResult> {
    // Fetch changed records using HubSpot's API with watermark-based pagination
  }
}
```

## Transform Types

The `FieldMappingEngine` supports 9 transform types configured via JSON in the `TransformPipeline` field:

| Type | Description | Config |
|------|-------------|--------|
| `direct` | Pass-through with optional default | `{ DefaultValue?: unknown }` |
| `regex` | Regex find/replace | `{ Pattern, Replacement, Flags? }` |
| `split` | Split string, extract by index | `{ Delimiter, Index }` |
| `combine` | Merge multiple fields | `{ SourceFields, Separator }` |
| `lookup` | Case-insensitive value mapping | `{ Map, Default? }` |
| `format` | Date/number formatting | `{ FormatString, FormatType }` |
| `coerce` | Type conversion | `{ TargetType: 'string'|'number'|'boolean'|'date' }` |
| `substring` | Extract portion of string | `{ Start, Length? }` |
| `custom` | JavaScript expression | `{ Expression }` |

### Transform Pipeline Example

```json
[
  { "Type": "regex", "Config": { "Pattern": "[^0-9]", "Replacement": "", "Flags": "g" } },
  { "Type": "substring", "Config": { "Start": 0, "Length": 3 } }
]
```

This pipeline strips non-numeric characters then extracts the first 3 digits (e.g., area code from phone number).

### Error Handling

Each transform step can specify `OnError`:
- `"Fail"` (default) — throws, halting the record
- `"Skip"` — skips the field entirely
- `"Null"` — sets the field to null

## API Reference

### Notifications

After a sync completes or fails, an optional `onNotification` callback receives a `SyncNotification` with pre-formatted subject and body text suitable for email delivery:

```typescript
const result = await orchestrator.RunSync(
    companyIntegrationID, contextUser, 'Scheduled',
    undefined,  // onProgress
    (notification) => {
        if (notification.Severity !== 'Info') {
            emailService.send({
                to: 'ops@example.com',
                subject: notification.Subject,
                text: notification.Body,
            });
        }
    }
);
```

**SyncNotification** properties:
- `Event`: `'SyncCompleted'` | `'SyncCompletedWithErrors'` | `'SyncFailed'`
- `Severity`: `'Info'` | `'Warning'` | `'Error'`
- `Subject` / `Body`: human-readable text ready for email
- `Result`: the full `SyncResult` for programmatic access

### IntegrationOrchestrator

- `RunSync(companyIntegrationID, contextUser, triggerType?, onProgress?, onNotification?)` — Executes a full sync run

### FieldMappingEngine

- `Apply(records, fieldMaps, entityName)` — Maps external records to MJ entity fields

### MatchEngine

- `Resolve(records, entityMap, fieldMaps, contextUser)` — Resolves Create/Update/Delete/Skip

### WatermarkService

- `Load(entityMapID, contextUser)` — Loads current watermark
- `Update(entityMapID, newValue, contextUser)` — Updates or creates watermark

### ConnectorFactory

- `Resolve(integration, sourceTypes)` — Creates connector instance via ClassFactory

### BaseIntegrationConnector (abstract)

- `TestConnection(companyIntegration, contextUser)` — Tests external system connectivity
- `DiscoverObjects(companyIntegration, contextUser)` — Lists available external objects
- `DiscoverFields(companyIntegration, objectName, contextUser)` — Lists fields on an object
- `FetchChanges(ctx)` — Fetches a batch of changed records
- `GetDefaultFieldMappings(objectName, entityName)` — Suggests default mappings

## Environment Variables

Operator-tunable knobs read from the process environment. All are optional with safe defaults.

### Schema materialization caps (operator guardrails)

These bound what a `create-tables` / RSU apply (`IntegrationApplyAll` / `ApplyAllBatch` / `ApplySchemaBatch`) may materialize. They are **deliberately env-only — NOT per-connection or GraphQL-settable** — because a cap a user could raise via the same API they apply with would be no guardrail. An over-limit selection is **rejected with a clear error (never truncated)**; discovery still surfaces every object/field, only materialization is capped.

| Var | Default | Effect |
|---|---|---|
| `MJ_INTEGRATION_MAX_TABLES` | unset = unbounded | Max tables a single apply may select; over-limit → apply rejected. |
| `MJ_INTEGRATION_MAX_COLUMNS_PER_TABLE` | unset = unbounded | Max columns any one selected table may have; over-limit → apply rejected. |

### Discovery (stage-2 streaming field discovery — no-describe / file-feed sources only)

Bound the data sample used to build a column corpus + lightweight PK guess (NOT a full scan). Also overridable **per-connection** via `IntegrationSetSyncConfig` (`discoveryBatchSize` / `discoveryMaxRecords` / `discoveryTimeBudgetMs`); precedence is explicit-opts > per-connection Configuration > env > default.

| Var | Default | Effect |
|---|---|---|
| `MJ_INTEGRATION_DISCOVERY_MAX_RECORDS` | 500 | Max records sampled before discovery stops and uses what it gathered. |
| `MJ_INTEGRATION_DISCOVERY_BATCH_SIZE` | 500 | Records per `FetchChanges` page during discovery. |
| `MJ_INTEGRATION_DISCOVERY_TIME_BUDGET_MS` | 300000 (5 min) | Wall-clock budget for the read-path discovery sweep. |
| `MJ_INTEGRATION_DISCOVERY_COMPOSITE_ROW_CAP` | 2000 | Row cap for composite-PK uniqueness checking. |
| `MJ_INTEGRATION_DISCOVERY_MAX_DISTINCT` | 100000 | Cap on distinct values tracked per field for uniqueness inference. |
| `MJ_INTEGRATION_DISCOVERY_SAMPLE_VALUE_CAP` | 10 | Sample values retained per field (for type/shape inference). |

### Sync / runtime

| Var | Default | Effect |
|---|---|---|
| `MJ_INTEGRATION_FULL_PUSH_MAX_RECORDS` | unset = unbounded | Cap on records pushed in a single full push. |
| `MJ_INTEGRATION_MAX_RUNS_PER_CI` | 100 | Run-history rows retained per CompanyIntegration (≤0 disables pruning). |
| `MJ_INTEGRATION_VERBOSE_RECORD_LOGS` | off | When `true`, emits per-record console logs (structured artifacts are unaffected either way). |

## Connection Configuration keys (sync limits)

Set in `CompanyIntegration.Configuration` (JSON) for one connection. Only positive whole numbers are honoured; anything else falls back to the default.

| Key | Default | Effect |
|---|---|---|
| `batchSize` | engine `MaxBatchSize` (200) | Records asked of the source per page. The memory governor may still shrink it under pressure. |
| `maxBatchesPerMap` | 5000 | Most pages one object may fetch in a run. Reaching it records a Critical `BATCH_CAP_REACHED` error, marks the object incomplete and ends the run `Failed`. For an object larger than `batchSize × maxBatchesPerMap` rows, raise `batchSize` first. |
| `watermarkLookbackSeconds` | connector's `WatermarkLookbackSeconds` (0; 300 for external-data-source connectors) | For connectors whose watermark is a monotonic timestamp, the next incremental's fetch filter starts this many seconds before the saved watermark, so rows that commit late are still fetched. The saved watermark is unchanged. `0` turns the overlap off. Ignored for non-timestamp watermarks. |

A run also ends `Failed` when an object stops on a missing or stale CRUD routine (`SchemaNotGeneratedError`, reason `Missing` or `Stale`): the first write that fails with "could not find stored procedure", "too many arguments specified" or "expects parameter ... which was not supplied" stops that object with one Critical error, and the fix is to run CodeGen for the entity.

## Deletes: DeleteBehavior, source delete flags and adopted rows

An entity map's `DeleteBehavior` decides what a deletion does to the MJ row — whether the source sent a delete, a full sync's orphan sweep found the record gone, or the source flagged it:

| DeleteBehavior | What happens |
|---|---|
| `DoNothing` | The MJ row is left as it is. |
| `SoftDelete` | The row is archived: `__mj_integration_SyncStatus = 'Archived'`, `__mj_integration_IsTombstoned = 1`, `__mj_integration_DeletedDetectedAt` stamped once. An entity with neither tombstone column cannot be archived: nothing is written or counted, and the run logs one `SOFT_DELETE_UNSUPPORTED` warning per map. |
| `HardDelete` | The row is deleted, except a row the integration **adopted** (below). |

**Source delete flags.** Sources that mark deletions on a live row (NetForum's `*_delete_flag = '1'`) are configured on the entity map's `Configuration`:

```json
{ "sourceDeleteField": "cst_delete_flag", "sourceDeleteValue": "1" }
```

A record whose field equals the value (compared as trimmed strings) follows `DeleteBehavior`: `SoftDelete` writes it tombstoned (inserting it tombstoned when MJ has no row, so its history stays queryable), `HardDelete` deletes an existing row the integration created (and prunes its record map, so later syncs that still see the flagged record skip it) and skips inserting a new one, `DoNothing` writes it as usual. Under `SoftDelete`, an entity with no tombstone columns is written live with a `SOFT_DELETE_UNSUPPORTED` warning. When the flag clears, the row comes back: `IsTombstoned = 0` and `DeletedDetectedAt = NULL`. A map with a delete flag configured skips the content-hash fast path, because the hash covers mapped fields only. Under `partitionReconcile` the flag counts toward the partition's rollup, so setting or clearing it is applied even when no mapped field changed.

**Adopted rows.** Each record map records its `Origin`: `Created` when the sync inserted the MJ row, `Adopted` when the row already existed and the sync matched it by key fields or primary key (rows mapped before this column existed are `Created`). Neither the orphan sweep nor a source delete flag hard-deletes an adopted row (a row matched with no record map counts as adopted on the flag path): it archives it when the entity has tombstone columns, and otherwise keeps it with an `ADOPTED_ROW_KEPT` warning.
