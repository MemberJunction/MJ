# @memberjunction/integration-engine

## 6.3.0-edge.9

### Patch Changes

- Updated dependencies [de4e013]
- Updated dependencies [7b03e2c]
- Updated dependencies [91c8f10]
- Updated dependencies [dfb7548]
- Updated dependencies [2c38356]
- Updated dependencies [d131c0f]
- Updated dependencies [45830d2]
- Updated dependencies [2f3929d]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [2109c11]
- Updated dependencies [ca5e5af]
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
- Updated dependencies [0fc1764]
- Updated dependencies [489bca4]
- Updated dependencies [89077b6]
- Updated dependencies [d2c28ec]
- Updated dependencies [6d352bd]
- Updated dependencies [08f9c75]
- Updated dependencies [8cb6ecf]
- Updated dependencies [d9f9681]
- Updated dependencies [024dae9]
- Updated dependencies [ff750f8]
- Updated dependencies [b1ad22f]
- Updated dependencies [fdd066b]
- Updated dependencies [bf182b1]
- Updated dependencies [14c53f6]
- Updated dependencies [c9e096d]
  - @memberjunction/core-entities@6.3.0-edge.9
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/health@6.3.0-edge.9
  - @memberjunction/integration-engine-base@6.3.0-edge.9
  - @memberjunction/integration-pk-classifier@6.3.0-edge.9
  - @memberjunction/integration-progress-artifacts@6.3.0-edge.9
  - @memberjunction/network-utils@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- 71607a5: A mapped custom property is now requested from the vendor. `FetchContext.RequestedSourceFields` was part of the connector contract but the engine never set it, so connectors for APIs that return only the properties they are asked for (HubSpot, Elevate, SFMC) requested their built-in list and a mapped property outside it never arrived (#6171). The engine now sends the distinct source fields of the active pull field maps with every page of a pull, plus the fields read by `combine` and `custom` transforms, the record filter and the source delete flag. The list is `undefined` when there is nothing to ask for, and discovery reads never carry it.

  Fields that now arrive could have been written or matched on wrongly, so a sync is stricter:
  - **Push-only field maps (`DestToSource`) no longer write on a pull.** Their source field still stays out of the overflow column. A pull of a map with only push-only field maps is skipped with an `ENTITY_MAP_HAS_NO_PULL_FIELD_MAPS` warning, in MemberJunction peer sync too.
  - **A push sends a push-only field's local value whenever the vendor's differs**, whatever the conflict policy, because MJ owns it. A blank (null or `''`) is sent only when the last synced snapshot shows there was a value to clear, also when the vendor's record cannot be read first.
  - **Clearing the last filled field of a record the vendor already has is now sent.** It used to be skipped as an empty update and never tried again.
  - **A push matches MJ field names in any upper/lower case spelling**, so a pull map to `tier` and a push map from `Tier` are one two-way field and follow the conflict policy.
  - **A key made of several fields matches existing rows only when every part has a value.** With a part missing, empty (`''`) or push-only, the record map decides, and a record with no record map is created.
  - **A field excluded from sync is excluded in any upper/lower case spelling, and when it arrives inside a nested object**, so it is not written or kept in overflow. Its field map does not run at all, so a default value cannot stand in for it, in a key or anywhere else.
  - **`partitionReconcile` now applies a source delete flag that is set or cleared** when no mapped field changed. The first sync after upgrading applies every partition of a map with a source delete flag once, because older partition snapshots do not record deletions.

  `FieldTransformEngine.GetReferencedFields(expression)` in `@memberjunction/global` returns the record fields a custom expression reads, from the same parsed expression the engine evaluates.

  Connector authors: add these names to the fields you already request, do not replace them, because the primary key, the watermark field and unmapped columns are not guaranteed to be in the list.

- 6b8ca93: Warm per-connection catalog object fields in batched, budget-aware queries (`WarmCatalogObjects`) before invoking `Connector.TestConnection` in `IntegrationConnectorCreationPipeline.stageConnectionTest`, add an optional `BaseIntegrationConnector.GetConnectionTestObjectNames` hook so connectors can declare specific objects (or `[]`) to warm even on wide catalogs past `FIELD_ROW_BUDGET`, emit a diagnostic warning when default pre-warming leaves active objects cold, bound `ConnectionTest` independently of `RunDeadlineMs` (`ConnectionTestTimeoutMs`, default 16min, with override settings named in the timeout error) with an idempotent release handle and `AbortSignal`-aware `WarmCatalogObjects` so transient pins and cold-loaded rows are always released exactly once (`ReleaseTransientCatalogObjects`) even when `TestConnection` or warming hangs past the deadline or settles late, and key `BaseRESTIntegrationConnector.GetCachedFields`'s per-instance memo on `CatalogFieldCacheVersion` and `CurrentCatalogCI` so cold-start discovery runs succeed at ConnectionTest without leaking pins or leaving stale field rows resident for Introspect, syncs, or subsequent discovery runs.
- Updated dependencies [d0ba4d4]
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
- Updated dependencies [e40c625]
- Updated dependencies [077e75d]
- Updated dependencies [7ac5bb1]
- Updated dependencies [2ede1b6]
- Updated dependencies [40bc8ae]
- Updated dependencies [2d639a2]
- Updated dependencies [0eed551]
- Updated dependencies [71c6988]
- Updated dependencies [7b4afd3]
- Updated dependencies [f32b2cd]
- Updated dependencies [fa1e499]
- Updated dependencies [a62e908]
- Updated dependencies [f185101]
- Updated dependencies [e46f23a]
- Updated dependencies [f6f497a]
- Updated dependencies [6588fbe]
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
- Updated dependencies [07f701b]
- Updated dependencies [ce90e62]
- Updated dependencies [5c73090]
- Updated dependencies [5ff32e5]
- Updated dependencies [4a01865]
- Updated dependencies [27113b0]
- Updated dependencies [8d4c404]
- Updated dependencies [cd5a96a]
- Updated dependencies [a0a744f]
- Updated dependencies [66701e9]
- Updated dependencies [b968fbe]
- Updated dependencies [43a2a7c]
- Updated dependencies [fd45e9d]
- Updated dependencies [e0e6006]
- Updated dependencies [5460078]
- Updated dependencies [5695bf3]
- Updated dependencies [b801051]
- Updated dependencies [9400d64]
- Updated dependencies [c0e888f]
- Updated dependencies [05c4a9f]
- Updated dependencies [a9aeb09]
- Updated dependencies [e0b6b7c]
- Updated dependencies [86708c2]
- Updated dependencies [e041051]
- Updated dependencies [22a2db3]
  - @memberjunction/core@6.3.0-edge.8
  - @memberjunction/core-entities@6.3.0-edge.8
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/network-utils@6.3.0-edge.8
  - @memberjunction/health@6.3.0-edge.8
  - @memberjunction/integration-engine-base@6.3.0-edge.8
  - @memberjunction/integration-pk-classifier@6.3.0-edge.8
  - @memberjunction/integration-progress-artifacts@6.3.0-edge.8

## 6.3.0-edge.7

### Minor Changes

- 300cb66: Guard `spClaimCompanyIntegrationRun` (SQL Server and PostgreSQL) so completed, failed, and cancelled `CompanyIntegrationRun` rows cannot be re-claimed, and prevent `RunOwnershipService` from firing `onLost` or `onCancelRequested` when an in-flight heartbeat renewal settles after `Release()`, stopping the heartbeat timer before invoking `onLost`.

### Patch Changes

- 20453db: Read the full per-connection catalog and choose a stable primary key during discovery.
  - Catalog reads (`CatalogScope`, `CatalogWriter`, `CompanyIntegrationCatalogStore`), the entity-map load of a sync, and the catalog reads of `IntegrationDeleteConnection` pass `IgnoreMaxRows: true`, so a connection with more than 1,000 objects, fields, or entity maps is not cut off by `UserViewMaxRows`.
  - `PickKeyFromStats` and the soft key pick order columns of equal distinct count by name (`DefaultPkNameRank`): the object's own `<objectName>id`, then a source `ID`/`Id`/`id`/`uuid`/`guid`/`pk` in any letter case, then other id-suffixed columns. The name never overrides the distinct count, and the order does not depend on column order or host locale.
  - The content-hash `ID` that the REST connector adds to a record without a key is marked, so discovery uses it as the key only when no source column qualifies and never as a parent key.
  - A key that discovery names replaces an earlier discovered key instead of joining it in a composite key.
  - Connectors can override `DiscoveryPkOptions` to supply their own key-pick options.

- 7702655: Clamp future `Timestamp` pull watermarks to the entity map's sync start time when they exceed current wall-clock time by more than 5 minutes (`DEFAULT_FUTURE_WATERMARK_TOLERANCE_MS`), preserving explicit numeric UTC offsets and emitting a `WATERMARK_FUTURE_CLAMPED` warning once per object. Also parses zoneless ISO timestamps as UTC consistently across `ClampFutureWatermark`, `SubtractWatermarkSeconds`, and full-sync watermark comparisons, and anchors full-sync and empty-fetch fallback watermarks to the map's sync start time.

  Note for operators: if `WATERMARK_FUTURE_CLAMPED` fires on a stored watermark on the first run after upgrading, clamping stops further skipping going forward, but rows modified while the watermark was previously in the future were skipped and require a full sync to recover.

- e87e567: Fixes live integration sync progress reporting across the engine, ownership persistence, GraphQL layer, and Explorer dashboard:
  - Adds `SyncProgressAggregator` to aggregate per-map, per-phase (`Pull` and `Push`) totals, count `EntityMapsCompleted` strictly from completed maps, format multi-map `CurrentEntity` labels, and persist bounded `Maps` summaries in `ProgressJSON`.
  - Serializes `RunOwnershipService.WriteProgress` with leading/trailing coalesced flushes, drains in-flight progress writes and heartbeat renewals via `FlushProgress()` before terminal saves, and preserves `ProgressJSON` across full-row entity saves.
  - Seeds resumed runs from completed map entries without double-counting interrupted maps, preserves `StartedAt` and prior `TotalRecords`, wires `SyncLogger`/`IntegrationProgressEmitter`/run recorder on resume, and reports progress from PeerSync (`MemberJunctionConnector.RunPipeline`).
  - Exposes `RunID`, `Status`, `RecordsDeleted`, and `Maps` on `IntegrationGetSyncProgress` / `IntegrationGetActiveOperations` and adds typed `GetSyncProgress` and `GetActiveOperations` methods to `GraphQLIntegrationClient`. Note for external API consumers: `GetSyncProgressAsync` and `IntegrationGetSyncProgress` now return `IsRunning: true` with `Status: 'Queued'` for queued runs (measuring elapsed time from enqueue `StartedAt`).
  - Enriches only `In Progress` runs with `ProgressJSON` in Explorer's `IntegrationDataService` and `ActivityComponent` so live record counts display without downloading `ProgressJSON` for historical runs.

- Updated dependencies [ca889af]
- Updated dependencies [26782a4]
- Updated dependencies [567e89a]
- Updated dependencies [a9792ef]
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
- Updated dependencies [fd477ef]
- Updated dependencies [93c5def]
- Updated dependencies [cefd3c7]
- Updated dependencies [7a6fce5]
- Updated dependencies [7416ce8]
- Updated dependencies [66f3be5]
- Updated dependencies [19cfc3a]
- Updated dependencies [9289779]
- Updated dependencies [5fdec2c]
- Updated dependencies [2bbabad]
- Updated dependencies [15b8d88]
- Updated dependencies [f690c3d]
- Updated dependencies [bdedecb]
- Updated dependencies [f1a0831]
- Updated dependencies [3c97651]
- Updated dependencies [a8a7f80]
- Updated dependencies [a6f9b2d]
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [e2c3f43]
- Updated dependencies [22ac2f9]
- Updated dependencies [dc2c3ae]
- Updated dependencies [40b434c]
- Updated dependencies [f122ec3]
- Updated dependencies [65c2745]
- Updated dependencies [8dfd21b]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/core-entities@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/health@6.3.0-edge.7
  - @memberjunction/integration-engine-base@6.3.0-edge.7
  - @memberjunction/integration-pk-classifier@6.3.0-edge.7
  - @memberjunction/integration-progress-artifacts@6.3.0-edge.7
  - @memberjunction/network-utils@6.3.0-edge.7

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

- 950a469: Add multi-instance connector support (`InstanceCode` and `StorageMode` on `CompanyIntegration`), allowing a single integration connector to run multiple isolated connections in one MemberJunction installation using either `Shared` storage mode (composite Soft PK `(natural_pk, __mj_integration_InstanceCode)`) or `Per Instance` storage mode (dedicated `<integration>_<instanceCode>` schema with distinct `SchemaInfo` entity-name prefixes).

  Note: A fail-closed guard (`LEGACY_SHARED_TABLE_CONFLICT`) prevents a second active connection of the same integration from syncing into legacy single-PK tables in that integration's derived schema until those tables are migrated to a composite key or the second connection uses `'Per Instance'` storage mode.

### Patch Changes

- 9db0caf: Fix legacy multi-connection Shared table guard (#7865) to ignore inactive sibling connections (`CompanyIntegration.IsActive = 0`), grandfather pre-#7592 `NULL`-code connection pairs sharing single-PK mirror tables with a warning, and add `mj integrations upgrade-shared` + `BuildSharedMultiInstanceUpgradePlan` for in-place composite-PK upgrades without a full re-sync.
- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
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
- Updated dependencies [efc5416]
- Updated dependencies [910f3e1]
- Updated dependencies [b7aacb7]
- Updated dependencies [83a7e6a]
- Updated dependencies [0c72686]
- Updated dependencies [5305047]
- Updated dependencies [daf4f82]
- Updated dependencies [1d34911]
- Updated dependencies [b1f263f]
  - @memberjunction/core@6.3.0-edge.6
  - @memberjunction/core-entities@6.3.0-edge.6
  - @memberjunction/integration-engine-base@6.3.0-edge.6
  - @memberjunction/health@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/integration-pk-classifier@6.3.0-edge.6
  - @memberjunction/integration-progress-artifacts@6.3.0-edge.6
  - @memberjunction/network-utils@6.3.0-edge.6

## 6.3.0-edge.5

### Minor Changes

- ff4f26e: Reads of per-user data now follow the records they describe. A read of one record by ID, through GraphQL, REST, the MCP entity tools or the A2A entity operations, runs the same read hooks as a view read, and a record the hooks remove is reported as not found; an update or delete of such a record through any of these paths, or as an item of a transaction group, changes nothing and is reported as not found. A mapped list of records leaves out each record the hooks remove. When `MJ: Files` is not already row-filtered for a caller, a file linked to records is readable only when the caller can read at least one of those records; files with no links and callers whose `MJ: Files` read is already row-filtered are unchanged. Record attachments store the full key of a record with a composite key. Peer sync refuses to page the change history of an entity unless the sync user is the system user or can read every record of that entity; a run records that refusal as a failure of that entity and continues with the other entities. The UI role metadata permissions scope reads to the caller's own diagnostic session chunks, agent run media, prompt run media, and own or shared agent examples, scope updates to the caller's own agent run media, and remove read access to diagnostic sender registrations. New core helpers `ParseStoredRecordKey`, `RecordKeyText`, `UserReadsEveryRecord`, `ReadableRecordKeyTexts`, `RecordPassesReadHooks`, `RowsPassingReadHooks` and `LoadRecordPassingReadHooks` check which stored record keys a user can read.

### Patch Changes

- 0d6674c: Skip unused row totals when paging through integration maps, archives, vector inputs and graph data. Group list members in a single pass, preserve the caller's selection order and keep distinct record keys separate in the membership cache.

  Build Top-N charts once per refresh while preserving totals and drill-downs when a real category shares the overflow label.

  Avoid allocating regular expressions for SQL string values that contain neither quotes nor null bytes.

- e8ca954: Failed entity saves and deletes no longer hand the executed SQL to the caller. Before, a caller not restricted by field-level security received the provider's full error, including the generated statement, its literal values and the audit-trail JSON; the SQL is now removed for every caller (the server log keeps the original). Unique-key and foreign-key violations become plain messages built from metadata, for example "A User with this Email already exists." (with the key fields in `LatestResult.Errors`, so a form can highlight them) and "This Role can't be deleted because other records still reference it (User Roles via Role).", on the direct, delete and transaction-group paths. In a failed transaction group only the item a violation concerns is told about it; the others read that their change was rolled back. MJServer's Apollo server also removes provider SQL from any GraphQL error message as a last line of defence.

  Code that reacts to a violation now reads a typed field instead of the message: `BaseEntityResult.ConstraintViolation` (`{ Kind: 'unique' | 'referenced' | 'missing-reference', EntityName, FieldNames, RelatedEntityName }`, no constraint name, value or SQL), checked with `IsUniqueViolation()` / `IsConstraintViolation()`. It reaches browser code through the GraphQL error's `extensions.constraintViolation`, a transaction group's serialized result and a remote graph save. The unique-key race recoveries (OAuth connected accounts and tokens, note promotion links, artifact version restore, inbound mailbox de-duplication), the integration engine's `DUPLICATE_KEY` / `FK_CONSTRAINT_VIOLATION` classification, the CRUD and scheduled-job delete actions, metadata-sync's troubleshooting tips and the credential and Theme Studio duplicate-name checks all use it.

- 83d9aea: Add flat non-paginated HTTP ETag conditional GET (`If-None-Match` → `304 Not Modified`) with engine-side `ChangeToken` watermark persistence, and incremental-only `GetParentExtraFilter` / `Configuration.parentExtraFilter` parent filtering skipped during full syncs.
- 0d6674c: Keep dataset status checks on their originating provider and combine duplicate requests within a batch. Stream documents as storage delivers them and preserve exact byte ranges.

  Batch outbound peer-sync mapping reads before saving the cursor. Limit the built-in Add All to List fetch to record keys and a readable label while preserving full-record events for custom consumers.

- Updated dependencies [d1ee189]
- Updated dependencies [0d6674c]
- Updated dependencies [cdbe74b]
- Updated dependencies [7bb2acf]
- Updated dependencies [c3d8b49]
- Updated dependencies [8d98e72]
- Updated dependencies [8bd7a1d]
- Updated dependencies [0dff249]
- Updated dependencies [1084584]
- Updated dependencies [8032d59]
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
- Updated dependencies [e8ca954]
- Updated dependencies [d445f8c]
- Updated dependencies [7ba0ca6]
- Updated dependencies [c72a3e3]
- Updated dependencies [8ac2001]
- Updated dependencies [3d22d7c]
- Updated dependencies [5623123]
- Updated dependencies [ed2e38b]
- Updated dependencies [529da2b]
- Updated dependencies [57852d7]
- Updated dependencies [20fe755]
- Updated dependencies [57852d7]
- Updated dependencies [8894a30]
  - @memberjunction/core@6.3.0-edge.5
  - @memberjunction/global@6.3.0-edge.5
  - @memberjunction/core-entities@6.3.0-edge.5
  - @memberjunction/integration-engine-base@6.3.0-edge.5
  - @memberjunction/integration-pk-classifier@6.3.0-edge.5
  - @memberjunction/integration-progress-artifacts@6.3.0-edge.5
  - @memberjunction/network-utils@6.3.0-edge.5

## 6.3.0-edge.4

### Patch Changes

- Updated dependencies [7df23fc]
- Updated dependencies [5ef6e11]
- Updated dependencies [7bbef32]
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
- Updated dependencies [9ccfb50]
- Updated dependencies [f7bacaf]
- Updated dependencies [9c7c6f9]
- Updated dependencies [8d49a6c]
- Updated dependencies [8953400]
- Updated dependencies [879b310]
- Updated dependencies [05b3c73]
- Updated dependencies [23f0b1d]
- Updated dependencies [dbba158]
- Updated dependencies [8092e61]
- Updated dependencies [67d5c39]
- Updated dependencies [6e30e7a]
- Updated dependencies [2226ab6]
- Updated dependencies [eb9ec88]
- Updated dependencies [c42ab64]
- Updated dependencies [1cab9bb]
- Updated dependencies [145b3d3]
- Updated dependencies [5dbb9bf]
- Updated dependencies [e384333]
- Updated dependencies [b122654]
- Updated dependencies [d764d60]
- Updated dependencies [5553c61]
- Updated dependencies [87241a9]
- Updated dependencies [b770f6c]
- Updated dependencies [7394157]
- Updated dependencies [8a333a1]
- Updated dependencies [6f3880c]
- Updated dependencies [01848f5]
- Updated dependencies [41f9a49]
- Updated dependencies [1aa7a89]
- Updated dependencies [31b3b9c]
- Updated dependencies [2e2c80e]
- Updated dependencies [14efaa9]
- Updated dependencies [a6ae336]
- Updated dependencies [8c7acb8]
- Updated dependencies [de0e568]
- Updated dependencies [f0e2e42]
- Updated dependencies [312ea76]
- Updated dependencies [1b9337e]
- Updated dependencies [f208eb1]
- Updated dependencies [311bca9]
- Updated dependencies [8e8b713]
- Updated dependencies [8b89d4c]
- Updated dependencies [cb62cb6]
- Updated dependencies [68b4778]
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
- Updated dependencies [29f39b5]
- Updated dependencies [569a39a]
- Updated dependencies [eed908a]
- Updated dependencies [4ba07bc]
- Updated dependencies [7f8082b]
- Updated dependencies [286b142]
- Updated dependencies [35eb436]
- Updated dependencies [aec9c43]
- Updated dependencies [0cea10e]
- Updated dependencies [d2c20d6]
- Updated dependencies [33cdef4]
- Updated dependencies [f58e880]
- Updated dependencies [87c7784]
- Updated dependencies [7ae044e]
- Updated dependencies [b9cb4a1]
- Updated dependencies [b3f7d63]
- Updated dependencies [f4d0a03]
- Updated dependencies [3ffb4e4]
- Updated dependencies [93c92f6]
- Updated dependencies [4abeff5]
  - @memberjunction/core@6.3.0-edge.4
  - @memberjunction/core-entities@6.3.0-edge.4
  - @memberjunction/integration-engine-base@6.3.0-edge.4
  - @memberjunction/integration-pk-classifier@6.3.0-edge.4
  - @memberjunction/integration-progress-artifacts@6.3.0-edge.4
  - @memberjunction/global@6.3.0-edge.4
  - @memberjunction/network-utils@6.3.0-edge.4

## 6.3.0-edge.3

### Minor Changes

- 09041a8: The website crawl behind `AutotagWebsite.Discover` reports only pages it has fetched and found alive, and reads sites politely.

  A link is now fetched before it is reported: a lasting client error (a 4xx other than 408, 425 and 429) is remembered as dead and never becomes an item; a Cloudflare challenge (`cf-mitigated`), a server error or no answer is tried once more at the end of the queue and then reported for Extract to decide; a file that is not HTML is reported without its links being read. The pages one level past `MaxDepth` are fetched (to know they are alive) but not read for links. `MaxPages` keeps its meaning, the most pages whose links are read: once it is reached the pages already found are still checked and reported, unread, and dead pages, files and retries do not count. A page's `Last-Modified` (read from the crawl's own fetch) now filters it against the walk's `Since`, as a sitemap `lastmod` already did; the separate HEAD request per page that did this before is gone (a rendered page keeps the `Last-Modified` of the HEAD or plain fetch before it). `Website.CheckLeafPages: false` reports the pages whose links will not be read unfetched, as before, saving the crawl one request per page at the cost of dead links becoming items. The resume token is now version 2; a version-1 token restarts the walk from the start page.

  Politeness: each host has its own rate limiter; a host that answers 429 (or 503 with Retry-After) is slowed and the fetch retried after the longer of what it asks and an exponential backoff; a page still limited goes to the back of the queue rather than losing its links (`Configuration.Website.RateLimit`: `MaxRetries` 3, `BackoffMs` 2000, `MaxBackoffMs` 60000, `RequestsPerSecond` 10, `MinRequestsPerSecond` 0.5).

  `RetryAfter` (`ParseRetryAfterValue`, `ExtractRetryAfterFromError`), `RetryRunner` (`WithRetry`, which gains a `Sleep` hook) and `RateLimiter` move from `@memberjunction/integration-engine` to `@memberjunction/network-utils`, unchanged otherwise, so the crawl shares them; integration-engine now imports them from there and **no longer exports them: code that imported them from `@memberjunction/integration-engine` must import them from `@memberjunction/network-utils`**. `Website.Concurrency` (default 1) fetches that many pages at a time.

  New, all off by default: `Website.MergeWwwAndScheme`, `StripTrackingParams` / `StripQueryParams`, `DedupCanonical`, `DedupRedirects`, `LoopLimit`, `SkipCalendarPaths`, `IncludePatterns` / `ExcludePatterns` (substrings, or `re:` regular expressions; the start page is always visited for its links), `UserAgent` (default `Mozilla/5.0 (compatible; MemberJunction/1.0)`, for the crawl's and Extract's plain requests; before, they sent the runtime's own) and `MaxResponseBytes`. A page's body that has not finished arriving 30 s after its headers, or when the walk is cancelled, is given up rather than read forever. `network-utils` gains `HttpRequestConfig.UserAgent` and `MaxResponseBytes` (refused while reading, `HttpError.IsTooLarge`; an error answer past it keeps its status, with no body). A sitemap is read up to the protocol's 50 MB rather than `MaxResponseBytes`, and a sitemap that cannot be read is logged. The options are documented on `IContentSourceConfiguration` (metadata JSONType); the generated `MJContentSourceEntity_IContentSource*` types are regenerated with them. To change the crawl, subclass: `AutotagWebsite.CreateCrawl` / `CreateCrawlFetchers`, and `WebsiteCrawl.ParsePage` / `CreateScope` / `CreateRateLimiter` are protected extension points.

  Safety and order: a URL the SSRF guard refuses is dropped (never rendered, retried or reported); a link that redirects off the site or onto an excluded page is not reported; `RootURL` is matched by origin and path segment (`/docs` does not cover `/docs-private`, and a look-alike host or another port is outside); robots.txt- and index-named sitemaps are read only on the start page's site, an HTML answer is not a sitemap, and sitemap reading resumes across parts. In `Always` mode a HEAD answering 429, 503 with Retry-After, or a challenge backs off instead of rendering; a failed render keeps the plain fetch's `retry-after` / `cf-mitigated`; a host's pause is capped at `MaxBackoffMs`, and only a real answer counts as a success for the rate limiter. The crawl's settings follow the pipeline's order: run, source `Configuration`, `SourceSpecificConfiguration` (its flat crawl keys included), source type, then the type's declared defaults. Each walk carries its own request, so overlapping walks on one driver never share a session or drop the SSRF guard. `MaxPages` of 0 or less means no limit; a duplicate page (`DedupCanonical` / `DedupRedirects`) does not count toward it. Login sessions' per-origin cookies (`AccessArtifact.OriginHeaders`) are sent by the crawl and by the RSS feed driver only to their own origin.

  The RSS feed driver sends a session only when the feed is on one of the session's origins (`AccessAppliesTo`, content-pipeline-base, which the content fetcher now shares). A page outside the results claims no dedup identity, so it cannot hide the page it redirects to or names as canonical; a start page outside the results that lands on a page inside them reports where it landed. A blank or null key in the settings' own `Website` no longer hides the same flat setting.

### Patch Changes

- Updated dependencies [574531f]
- Updated dependencies [a7b17a7]
- Updated dependencies [00cb061]
- Updated dependencies [1be3deb]
- Updated dependencies [f1c190c]
- Updated dependencies [bed80a1]
- Updated dependencies [e7a45da]
- Updated dependencies [0dafd1c]
- Updated dependencies [3a1d657]
- Updated dependencies [3d45d8d]
- Updated dependencies [c1bcf3e]
- Updated dependencies [27fb947]
- Updated dependencies [082de8a]
- Updated dependencies [c0a0ef2]
- Updated dependencies [ee1eeae]
- Updated dependencies [313d7a2]
- Updated dependencies [8b16556]
- Updated dependencies [09041a8]
- Updated dependencies [0c36252]
- Updated dependencies [290aa17]
- Updated dependencies [a944b44]
- Updated dependencies [09041a8]
- Updated dependencies [77de7d0]
- Updated dependencies [be86b49]
- Updated dependencies [f386d68]
- Updated dependencies [b628e28]
- Updated dependencies [44fb6a6]
- Updated dependencies [71817de]
- Updated dependencies [497b754]
- Updated dependencies [619fbbd]
- Updated dependencies [09041a8]
  - @memberjunction/core-entities@6.3.0-edge.3
  - @memberjunction/core@6.3.0-edge.3
  - @memberjunction/global@6.3.0-edge.3
  - @memberjunction/network-utils@6.3.0-edge.3
  - @memberjunction/integration-engine-base@6.3.0-edge.3
  - @memberjunction/integration-pk-classifier@6.3.0-edge.3
  - @memberjunction/integration-progress-artifacts@6.3.0-edge.3

## 6.3.0-edge.2

### Minor Changes

- 5f514f2: Implement the MJ Peer Sync (`MemberJunctionConnector`) core and in-process pipeline (#6021 / #6502), including the `RecordChange` T-SQL migration (`CHK_RecordChange_Source` `'Sync'`, `spCreateRecordChange_Internal` `@IntegrationID`, and `IX_RecordChange_EntityID_ChangedAt`), server-only `BaseEntity.SetSyncContext` (`RecordChange.Source = 'Sync'`, `Integration.ID` FK binding, and `IRecordChangeSyncContext` provenance with optional `OriginUserEmail` for service accounts across `MJCore` and SQL Server / PostgreSQL data providers), Tarjan SCC + two-pass nullable FK cycle planning in `@memberjunction/record-graph`, per-record `EntityVectorSyncer.VectorizeRecords` and batch `DuplicateRecordDetector.FindCandidatesForValues`, `ComputeThreeWayFieldMerge` and the `BaseIntegrationConnector.RunPipeline` seam (plus incremental push `'MJ: Record Changes'` and `EntityID` record-map lookup fixes), and the `SchemaPlanner`, `ChangeSetPlanner`, `PeerIdentityGate`, `PeerSyncApplier`, `PeerSyncEndpointService` (`InProcessPeerSyncTransport` + per-run `FlushDeferredForeignKeys`), `PeerSyncDoorbell`, and `MemberJunctionConnector` modules.

### Patch Changes

- b428089: Incremental push (Push / Bidirectional entity maps) now selects, pushes and advances correctly. Four defects in `IntegrationEngine`'s push path, found while proving the Informz bidirectional connector against the real engine, each made incremental push a silent no-op or a permanently stalled loop for every connector:
  - **Record Changes entity name.** The push loader queried the unprefixed `Record Changes` entity; the only registration is `MJ: Record Changes`, so the RunView failed, the loader returned nothing, and no incremental push ever found a change.
  - **JSON-quoted push watermark.** A `simple` RunView returns `ChangedAt` as a `Date`; assigned to the text watermark it serialised with quotes (`"2026-…Z"`), and the next pass's `ChangedAt > '…'` filter could never match. `ChangedAt` is now normalised to ISO text in the loader.
  - **A Delete that cannot be performed errored forever.** A Delete for a record with no record map (never pushed) or for a connector without delete support was routed into the create/update branches with no attributes, refused by the connector, counted errored, and re-selected on every pass because the watermark was held. It is now a documented `PUSH_SKIPPED` and the watermark may advance (while a failed record-map read throws so transient lookup errors retry instead of skipping). The push record-map lookup also scopes by `EntityID`.
  - **Watermark precision.** `ChangedAt` has up to seven fractional digits in the database but reaches the engine at millisecond precision, so a record changed at `.2666667` sat above a `.266` watermark and was re-pushed on the next pass. The stored push watermark rounds up to the next whole millisecond whenever doing so remains strictly below the earliest failed record's timestamp.

  Deployed Push or Bidirectional maps that have silently pushed nothing will begin pushing MJ changes to their vendors after this lands. On a map with no existing push watermark (`WatermarkValue` null), the first incremental push runs with no `ChangedAt` lower bound and replays the entity's full `MJ: Record Changes` history (excluding System-user rows); operators who want to push only new changes going forward should set a push watermark before upgrading.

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
- Updated dependencies [d7a630c]
- Updated dependencies [d7a630c]
- Updated dependencies [3c2a521]
- Updated dependencies [dfc0449]
- Updated dependencies [2122c07]
- Updated dependencies [0711e70]
- Updated dependencies [90174df]
- Updated dependencies [29f6a8b]
- Updated dependencies [c799eea]
- Updated dependencies [a1ed57b]
- Updated dependencies [4feb8ad]
- Updated dependencies [d7a630c]
- Updated dependencies [59afb5f]
- Updated dependencies [9499d4b]
- Updated dependencies [d635ec5]
- Updated dependencies [5f514f2]
- Updated dependencies [3d5adab]
- Updated dependencies [9471265]
- Updated dependencies [d529e66]
- Updated dependencies [942e220]
- Updated dependencies [62f6560]
- Updated dependencies [346795c]
- Updated dependencies [6d26f4f]
- Updated dependencies [a5dbc84]
- Updated dependencies [c63e493]
- Updated dependencies [96bf010]
- Updated dependencies [b7ee801]
- Updated dependencies [193d979]
- Updated dependencies [49a5866]
- Updated dependencies [6cd3f38]
- Updated dependencies [be7f58e]
  - @memberjunction/core-entities@6.3.0-edge.2
  - @memberjunction/core@6.3.0-edge.2
  - @memberjunction/global@6.3.0-edge.2
  - @memberjunction/integration-engine-base@6.3.0-edge.2
  - @memberjunction/integration-pk-classifier@6.3.0-edge.2
  - @memberjunction/integration-progress-artifacts@6.3.0-edge.2

## 6.3.0-edge.1

### Minor Changes

- d4350c0: Integration engine fixes, with two migrations (minor).
  - Connection Configuration `batchSize`, `maxBatchesPerMap` and `watermarkLookbackSeconds`. Reaching the page cap fails the run with `BATCH_CAP_REACHED`; any Critical error fails the run; stale CRUD procedures stop the object after one error (`SchemaNotGeneratedError.Reason = 'Stale'`); monotonic timestamp watermarks re-read a short overlap (300 s for external-data-source connectors).
  - SoftDelete on an entity without tombstone columns is refused with `SOFT_DELETE_UNSUPPORTED` instead of counting a delete that never happened. Entity-map `sourceDeleteField` / `sourceDeleteValue` follow `DeleteBehavior` for sources that flag deletions. New `CompanyIntegrationRecordMap.Origin` (`Created` / `Adopted`); neither the orphan sweep nor a source delete flag under HardDelete hard-deletes an adopted row. A flagged row under HardDelete prunes its record map once deleted, and a matched row already gone counts as skipped, not errored.
  - New index `IX_CompanyIntegrationRun_CompanyIntegrationID_StartedAt`; `vwCompanyIntegrations` finds the latest run with `OUTER APPLY`.
  - Staging columns keep declared integer, decimal, float, boolean and date types for new columns; CodeGen re-selects a created row NULL-safely on nullable key columns.
  - The Integration Connections Create Tables panel shows a listing failure with Retry.

### Patch Changes

- 2b4969f: Replace backtracking regexes (CodeQL `js/polynomial-redos`) with linear scans: new `TrimTrailingChars`, `TrimLeadingChars`, `TrimChars` and `IsEmailShaped` helpers in `@memberjunction/global`, used for URL, path and base64 trims and email-shape checks, plus index scans for Markdown fences and Slack link conversion. Results are unchanged for every input.
- Updated dependencies [d4350c0]
- Updated dependencies [2f64a46]
- Updated dependencies [e5a392f]
- Updated dependencies [5c0fba9]
- Updated dependencies [2d938cf]
- Updated dependencies [2006748]
- Updated dependencies [7a3333e]
- Updated dependencies [0f4d357]
- Updated dependencies [1351528]
- Updated dependencies [3abebb3]
- Updated dependencies [4ba5642]
- Updated dependencies [44b885a]
- Updated dependencies [e768fd4]
- Updated dependencies [e912249]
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
- Updated dependencies [1f24d8a]
- Updated dependencies [c51c6f3]
- Updated dependencies [35bffba]
- Updated dependencies [86326f2]
- Updated dependencies [a9e640a]
- Updated dependencies [46173bd]
- Updated dependencies [4262206]
- Updated dependencies [f53f828]
- Updated dependencies [2b4969f]
- Updated dependencies [dc30912]
- Updated dependencies [d1bf1c9]
- Updated dependencies [0af123e]
- Updated dependencies [cdcbfd1]
- Updated dependencies [05100bd]
- Updated dependencies [fff3a52]
- Updated dependencies [f5ccd44]
- Updated dependencies [38ca94f]
- Updated dependencies [6ea73e6]
- Updated dependencies [7ad8b8a]
- Updated dependencies [1197598]
- Updated dependencies [ce32cbf]
- Updated dependencies [64cc6f4]
- Updated dependencies [7747b73]
- Updated dependencies [3e9d745]
- Updated dependencies [687393c]
  - @memberjunction/core@6.3.0-edge.1
  - @memberjunction/core-entities@6.3.0-edge.1
  - @memberjunction/global@6.3.0-edge.1
  - @memberjunction/integration-engine-base@6.3.0-edge.1
  - @memberjunction/integration-pk-classifier@6.3.0-edge.1
  - @memberjunction/integration-progress-artifacts@6.3.0-edge.1

## 6.3.0-edge.0

### Patch Changes

- 3615622: Pull entity maps can now drop source records and resolve parent references, both declared on the entity map's `Configuration` (#5254).
  - **`recordFilter`** — conditions on the source record's own fields, e.g. `{"recordFilter":[{"field":"accountType","notIn":["Heading","Total","Begin-Total","End-Total"]}]}`. Every condition must hold for a record to be kept. Excluded records count as skipped, not errored, and are still seen by orphan detection. Deletes are never filtered. A malformed filter fails the map before anything is fetched.
  - **`resolveReferences`** — destination foreign-key fields whose mapped value is the parent's external id, e.g. `{"resolveReferences":["DimensionID"]}`. The engine swaps each value for the parent's MJ id through this company integration's record maps for the field's related entity (written when the parent's map synced, which the dependency layers run first). A value with no record map is a `MATCH_RESOLUTION_ERROR` on that record, which is not written. A field that is not a foreign key fails the map.
  - New sync log event `sync.entity-map.filtered`. New exports from `RecordFilter` and `ReferenceResolver`.

- d693139: A pull entity map with no field maps is no longer synced, and the post-restart apply builds field maps from the connection's persisted catalog.
  - **Engine.** A pull map with no active field maps is skipped right after its field maps load, before the watermark read and before any fetch. The skip records one Critical `CONFIGURATION_ERROR` (the run's ErrorLog is written from it), puts the object on `IncompleteObjects`, emits an `ENTITY_MAP_HAS_NO_FIELD_MAPS` warning and a `sync.entity-map.skipped` event, and counts no records. Before this, the engine fetched the object in full: a soft-key table refused every record (`KEYLESS_RECORD_REFUSED`) and any other table got empty rows. A failed field-map read now throws `FIELD_MAPS_UNREADABLE` and fails that map, instead of reading as "no field maps".
  - **Server.** After an apply's restart, each object's field maps come from the connection's persisted ACTIVE field rows (`LoadScopedFieldsForBuild`, now narrowable to named objects). The connector's `IntrospectSchema` runs only for objects with no persisted fields, and only those objects are warmed. Before this, every object was introspected, which is a live re-discovery on a connector whose introspection calls the vendor. A map that still ends with no field maps is logged with `console.error('[RSU] NO FIELD MAPS for …')`, is not counted as mapped, and fails the run's CreateEntityMaps stage with the objects named. Field-map save failures are logged with the entity's error.

- 66fcfde: Preserve native SQL column types (`INT`, `BIGINT`, `SMALLINT`, `TINYINT`, `DECIMAL(p,s)`, `FLOAT`, `BIT`/`BOOLEAN`, `DATE`, `DATETIMEOFFSET`/`TIMESTAMPTZ`, `TIME`, `UNIQUEIDENTIFIER`/`UUID`) and `Precision`/`Scale` across `IntegrationSchemaSync` and `TypeMapper` instead of falling back to `NVARCHAR`/`NVARCHAR(MAX)`, while warning and skipping cross-family `ALTER COLUMN` conversions (such as `NVARCHAR` to `INT` or `DECIMAL`) on existing columns in `SchemaEvolution.DiffSchema` to prevent conversion failures or precision loss on existing data. Add idempotent non-unique auto-indexing for Soft PKs (`IX_*_PK`), Soft FKs (`IX_*_FK_*`), and Organic Keys (`IX_*_OK_*`) across runtime `CREATE TABLE` and `SchemaEvolution` `ALTER TABLE` with SQL Server key-width capping (`<= 450` chars) and `sys.index_columns` key-tuple deduplication.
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
- Updated dependencies [0ebebfe]
- Updated dependencies [9eb002d]
- Updated dependencies [1dd1af1]
- Updated dependencies [87ac205]
- Updated dependencies [18bb8fa]
- Updated dependencies [6049806]
- Updated dependencies [63636e0]
- Updated dependencies [abb285b]
- Updated dependencies [4884a47]
- Updated dependencies [5c3d369]
- Updated dependencies [b2789ee]
- Updated dependencies [31cc053]
- Updated dependencies [2641e47]
- Updated dependencies [b332459]
- Updated dependencies [100b9c2]
- Updated dependencies [6bd8271]
- Updated dependencies [6fd9fb7]
- Updated dependencies [70b5e38]
- Updated dependencies [28cec7d]
- Updated dependencies [b68d388]
- Updated dependencies [5c4fa7c]
- Updated dependencies [8c3c8a4]
- Updated dependencies [fbbc06a]
- Updated dependencies [7ace3ee]
- Updated dependencies [2b349b9]
- Updated dependencies [d87bb40]
- Updated dependencies [c889b72]
  - @memberjunction/core@6.3.0-edge.0
  - @memberjunction/core-entities@6.3.0-edge.0
  - @memberjunction/global@6.3.0-edge.0
  - @memberjunction/integration-engine-base@6.3.0-edge.0
  - @memberjunction/integration-pk-classifier@6.3.0-edge.0
  - @memberjunction/integration-progress-artifacts@6.3.0-edge.0

## 6.2.0

### Minor Changes

- ccfd553: Integration GraphQL additions: `IntegrationStartSchemaRefresh` (detached discovery start returning a tailable run id), live `RecordsCreated/Updated/Errored/Skipped` that actually count, offset paging on sync history and run listing with per-entity counts recovered from the run artifact, `IntegrationGetActiveOperations`, and `IntegrationProbeCredentials` (tests credentials without persisting anything).

### Patch Changes

- b1295d2: Discovery stops for memory instead of being killed, and no longer has to hold the whole catalog to finish.
  - **A memory budget beside the time budget.** Introspect and PK classification stop taking on new work when the V8 heap reaches `HEAP_STOP_FRACTION` of its limit or resident memory reaches `RSS_STOP_FRACTION` of the box, keep what they gathered, and report `HOST_MEMORY_PRESSURE`. PK classification refreshes only the catalog (not every engine dataset) and yields to the collector every 25 objects. A discovery sample never requests a page larger than its target.
  - **An absolute heap floor.** `heap_size_limit` includes a fixed ~192 MB young-generation reserve that live data never occupies, so a fraction of it alone sits above V8's real abort line on any heap under ~2.4 GB. The heap gate also stops when no more than `HEAP_STOP_MIN_HEADROOM_BYTES` (320 MB) remain; large heaps are unaffected.
  - **Streaming introspection.** `IntrospectSchemaOptions.OnObject` lets a caller take each object as a base connector builds it (`SourceSchemaInfo.Streamed` says it did). The creation pipeline uses it to sample and persist each object as it is produced, carrying only object names to a final pass that retires absent objects — so peak memory is one object, not the catalog. `PersistDiscoveredSchema` gains `DeactivateAbsentObjects` / `DeactivateAbsentFields`, each defaulting to `DeactivateAbsent`. Connectors whose `IntrospectSchema` does not forward the option behave exactly as before.

- 420fc02: Discovery no longer persists an object with no fields. Two independent routes led there, both ending with an object that maps to nothing and syncs nothing, while the run reported a sample that had succeeded.
  - **A runtime-discovered object was never sampled at all.** `BaseRESTIntegrationConnector.DiscoverySampleRecordStream` opened by resolving the object from the engine cache, and that lookup throws when the object has no persisted row. Sampling is what decides what the row will contain, so it necessarily runs before the row exists: the throw fired on the first line, before the connector was consulted, and unwound into the failure fallback. The whole sampling chain therefore ran with zero records for precisely the objects discovery exists to learn — no statistical primary key, no observed column widths. The lookup is now optional. A missing row disqualifies only the record-constrained sampler, which reads the object's API path and ID; the generic `FetchChanges` loop needs neither and hands routing to the connector, which owns first contact with an object the catalog has never seen. Deadline and watchdog forwarding on that route are unchanged.
  - **An empty source table produced a fieldless object.** A sample returns zero fields whenever it saw zero records, which is the ordinary state of an empty table rather than a malfunction — so it never threw, never took the existing fallback, and the empty result was written out verbatim as the object's schema. Because discovery does not re-run on its own, the emptiness of a table at one moment became a permanent property of the schema, even though the connector's describe surface knew the columns throughout. `StageIntrospect` now consults that describe surface as a last resort before persisting an object with no fields, and reports it on the existing `discover-fields-fallback` channel so a discovery that learned nothing stays distinguishable from one that succeeded.

    The backstop is deliberately placed at the point of persistence and gated on there being no declared fields either, because zero fields is also a _designed_ outcome: a composition child whose parent tuple is unknowable adjourns to declared-only fields on purpose. Only the two paths where the sample is the sole source of fields — a runtime-discovered object, and a name-only declaration — can reach the backstop; an object that declared fields keeps them and merges exactly as before.

- f68e17b: The discovery run deadline — the outermost bound, and the only one that can fail a whole run — is configurable per connection and defaults to 12 hours. Resolution order is the explicit `RunDeadlineMs` argument, then the connection's `Configuration.runDeadlineMs`, then `MJ_INTEGRATION_RUN_DEADLINE_MS`, then the default; `0` disables the ceiling, and a negative, non-numeric or malformed value falls through rather than disabling it. The default was 45 minutes, which failed large catalogs mid-introspection and discarded everything gathered; the ceiling exists to release a run that has hung, not to bound one that is merely big.
- 794660a: Discovery no longer caps a sampled string width at 4000 when twice the observed value exceeds it: past 2,000 observed characters it returns MAX, and `MergeLength` treats MAX as unbounded (1,001–2,000 observed keeps 4000, which holds 2–4x it); fixes that lived only in a deployed patch set — the first-discovery heal (now scoped to the objects it missed, reported as a warning if it fails, and reporting the first pass's counts), the run-boundary watermark pin, the prefetch-cache leak — are in source with pinning tests; a relative import without `.js` is a guarded boot error. A keyset scan whose page hits the fetch timeout is suspended for the run (no retry, no page-skip re-request stacked on the abandoned attempt) and resumes from its persisted key next run, where the page is retried; the record-map and run-detail saves enrol in an active write group like the entity saves. A run that leaves objects INCOMPLETE — suspended, aborted, pages skipped or overlapped, or short of the source's stated total — names them in its completion message after any error count, and the REST base now passes the API's stated total out as `SourceTotalRecords`.
- a1a7e2c: Schema evolution acts on the watermark-field change it already detects, and the remaining bare RSU pipeline calls retry.

  **A watermark-field change now resets the watermark (MJ-RUN-37).**

  When a connector upgrade moves an object's incremental cursor to a different source column, `IntegrationSchemaSync.UpsertObject` has always overlaid `IntegrationObject.IncrementalWatermarkField` and recorded `'IncrementalWatermarkField'` on a local `changes` array. Nothing consumed that array. The schema evolution's `changedObjects` — the only input to `ResetPullWatermarks` — was built from a physical column diff and a field-map add/disable, and a cursor swap produces neither: no column moves and no field map changes. So the object read as unchanged, its Pull watermark survived, and the next incremental sync applied the OLD column's stored value as a lower bound on the NEW one.

  Where the new column sorts later than the old one, every row below that value is filtered out at the source and never fetched again. Nothing reports it. On an incremental the source returns a total consistent with the filter it was handed, so the run's fetch-integrity check sees fetched equal to expected and closes clean — the defect produces silent, permanent absence rather than an error or a duplicate.

  The fix is wiring, not detection. `ObjectMergeLog` now carries the `ChangedAttributes` the persist layer already computed, and `IntegrationSchemaEvolution` consumes it through a new pure helper, `ObjectsWithWatermarkFieldChange`, so such an object is marked changed and its Pull watermark is reset exactly as a column change already does. The helper is scoped to the evolution's CONTINUING entity maps and excludes newly-created objects, so it cannot inflate the change set (and therefore `HasChanges`, and therefore a full re-fetch) with objects nothing can act on.

  `SupportsIncrementalSync` is deliberately NOT covered: the persist layer never writes that column on an existing row, so there is no detected change to consume. Making it work is a detection change, not a wiring one.

  **The remaining bare `RunPipelineBatch` calls retry (MJ-APPLY-6 residual).**

  `SchemaBuilder.RunSchemaPipeline` already states the reason: the pipeline's expensive middle steps (`ExecuteMigration`, `RunCodeGen`, `CompileTypeScript`, `RestartMJAPI`) fail transiently, `RunPipelineBatchWithRetry` whitelists exactly those and refuses to replay once anything has been applied, and "the callers simply never used it". Three of the four remaining bare call sites now do: `IntegrationApplySchemaBatch` (parity with its single-connector sibling, which retries), `IntegrationSchemaEvolution`, and the post-sync `CustomColumnPromoter` (which runs unattended, mid-sync, where a dropped promotion is invisible).

  `RunRuntimeSchemaUpdateBatch` deliberately keeps the bare call, now with the reason stated in the code: it replays CALLER-AUTHORED SQL, and `executeMigration` is not transactional — it issues one `ExecuteSQL` per GO/statement chunk, so a migration that fails on a later chunk leaves earlier chunks committed while the step records `failed`, which is exactly the state a replay reads as safe. For SchemaBuilder-generated DDL that risk is accepted upstream; for arbitrary operator SQL it is not.

- 4283a82: `SafeExpressionEvaluator` now allowlists identifiers instead of denying a fixed list, and field-rule / integration formulas go through the same screen before they compile (#5569, CodeQL #183, #184, #185).
  - **Identifiers.** A free name must be an evaluation-context key, an arrow-function parameter in scope, `undefined`/`NaN`/`Infinity`, or an approved global (`APPROVED_EXPRESSION_GLOBALS`) used as a call. `fetch`, `setTimeout` and every other host global are refused, as are approved globals used as values or callbacks (`Math.PI`, `items.map(Number)`, `Object.assign`).
  - **Callbacks.** `.some()`, `.every()`, `.find()`, `.filter()`, `.map()` and `.reduce()` take only an inline arrow function. Arrow functions are not allowed anywhere else. `JSON.parse`/`JSON.stringify` take only a literal or array literal as the reviver/replacer.
  - **Context keys** must match `/^[A-Za-z_$][\w$]*$/`; any other key fails the evaluation. Function-valued properties of class instances are dropped from the cloned context.
  - **New API.** `SafeExpressionEvaluator.ScreenExpression(expression, allowedIdentifiers)` screens without compiling. `ValidateSyntax` takes optional `contextKeys`.
  - **Formulas.** `FieldTransformEngine` screens `formula` and `custom` expressions with `value` and `fields` as the only names. A rejected expression throws `Expression rejected: ...` and is handled by the step's `OnError` policy like a compile error.
  - **Methods.** Added pure string/array/number methods to the safe-method list: `split`, `slice`, `substring`, `join`, `concat`, `charAt`, `at`, `padStart`, `padEnd`, `toFixed`, `toPrecision`.
  - Unbalanced-parenthesis errors are reported only when the expression fails to parse, so a parenthesis inside a string literal no longer rejects it.
  - Tests in `ai-core-plus` and `integration-engine` updated for the new rules (approved namespace methods are no longer readable as values; a malformed custom expression is now refused by the screen before `Function` is reached).

- d659bb2: `ActionMetadataGenerator` writes a `primaryKey` on every generated Action, Action Param and Action Result Code. Before, its records carried only `fields`, so `mj sync push` inserted every action again on each push of regenerated metadata. A new optional `ExistingActionRecords` config takes the previously generated records and reuses their IDs: actions match by `Name`, params by `Name` + `Type`, result codes by `ResultCode`. A regenerated file then updates the rows it created before. No ID is handed out twice.
- 477b49b: A sync no longer keeps the response pages of a connector in memory after it has processed them.

  A connector that parses response text with a regex returns values that point into the page they came from, so keeping one value keeps the whole page. The engine kept three kinds of these values after their batch:
  - **Record IDs for orphan detection.** The ID of every record of an entity map stays in a Set until the map ends, so every page of the map stayed in memory until then.
  - **Samples of IDs that a later page serves again.** Up to 5 per entity map stay until the map ends, for the overlapping-pages warning.
  - **Samples of unmapped columns.** Up to 20 values per unmapped column stay in the run result until the run ends, for schema promotion. A column that is mostly empty takes its samples from many pages. A sample can also be an object or an array (for example, from an XML parser) that holds parsed strings.

  All three now keep a copy (`DetachString`; a plain object or array sample is parsed back from its JSON), so a page is released when its batch is done. On a production sync of wide objects (about 7 MB per page of 200 rows), these values kept more than 2 GB of pages in memory.

- 2c38278: `IntegrationEngineBase` no longer loads `MJ: Company Integration Field Maps` at startup. A consumer reads the field maps of one entity map on demand with `LoadFieldMapsForEntityMap(entityMapID, contextUser?, provider?)`.

  The engine is `@RegisterForStartup`, so every server process and every browser tab loaded the whole field-map table. A deployment with about 86,000 field maps read about 88 MB per load. That result is larger than the per-entry cache limit, so it was never cached and every load went back to the database. On a production API each load blocked the event loop for 9 to 13 seconds. The only reader, the integration mapping workspace, reads one entity map at a time.
  - Removed from `IntegrationEngineBase`: the `FieldMaps` getter, `GetFieldMapsForEntityMap`, and the `FieldMaps` option of `SeedForTesting`.
  - Removed from `IntegrationEngine`: the `FieldMaps` pass-through. `GetFieldMapsForEntityMap` is replaced by `LoadFieldMapsForEntityMap(entityMapID, contextUser?)`.
  - `IntegrationDataService.LoadFieldMaps` reads through `LoadFieldMapsForEntityMap` and now uses the provider it is given.
  - `LoadFieldMapsForEntityMap` throws when the read fails, so a failed read is not taken for an entity map with no field maps.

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

- 315e8f7: Per-connection integration catalog, engine half: a resolution API and catalog scope (`WithCatalogScope`/`RunInCatalogScope`), a `CatalogSource` flag (`Shared` | `PerConnection`, per connection or via `MJ_INTEGRATION_CATALOG_SOURCE`), and a catalog writer that persists discovery into the connection's own rows and rebases them from the declared definition. Flag off is byte-identical behaviour. `MJ_INTEGRATION_CATALOG_STRICT=1` makes the declared catalog read-only at runtime. The per-connection rows are never loaded at boot: a catalog scope loads its connection's objects and a narrow dependency-edge set, and field rows are warmed per object into a row-bounded cache that the sync loop warms and pins around each entity map. Catalog reads made during a run (the scope's loads, the catalog store, the catalog writer) bypass the query-result cache, whose entries for these entities are not invalidated by the run's own writes.
- 9c2a051: Fix "Maximum call stack size exceeded" in the full-sync orphan sweep and full push on large record maps. The record-map loader set `IgnoreMaxRows`, which also drops `MaxRows`, so its first "page" was the whole map (~126k rows on one HubSpot portal) and `rows.push(...page)` overflowed the stack. It now pages at `MaxRows` and appends without spreading.
- 9a2d7cc: RunView's `TotalRowCount` contract is now explicit: a number is always a real total, and `undefined` means the caller passed `SkipTotalRowCount: true`.

  **Contract change.** `RunViewResult.TotalRowCount` is now optional (`TotalRowCount?: number`). With `SkipTotalRowCount: true` it is always `undefined`, including on a page that was not full, where it used to be the number of rows returned. A caller that needs a total must not pass the flag. Strict TypeScript consumers that read the field will see a compile error; a call without the flag always gets a number, so `?? 0` is safe there. `ResultType: 'count_only'` ignores the flag and always counts.

  `MaxRows: 1` is no longer special-cased: a full page of one row now runs the same count as any other full page and reports the real total. Callers that only read `Results` should pass `SkipTotalRowCount: true` to avoid that second query; about 270 such reads in this repo now do. `SkipTotalRowCount` is now sent over GraphQL, so browser callers can use it too.

- 0a348e2: `RunViewParams.SkipTotalRowCount` — an explicit caller opt-out of the extra COUNT round trip. A row-limited read that comes back exactly full runs the count SQL as a second, sequential query, and a paginated read counts up front; a caller that only consumes `Results` can now skip both. (`next` already skips the full-page count for a `MaxRows: 1` probe; this covers every other read that never reads `TotalRowCount`.) With the flag, `TotalRowCount` is the number of rows returned; `count_only` ignores it. Calls with the flag get their own RunView cache slot (`strc:1`), so a counted and an uncounted result are never served for each other. The integration engine's per-record match lookups set it explicitly.
- 3f92ec2: Sync lifecycle: `IntegrationGetResourcePressure` plus run warnings before a host runs out of memory or disk; deactivating a connection pauses its schedules, requests cancel of an in-flight sync and refuses refresh/evolution with a named reason; schema evolution offers accumulated custom columns and materialises accepted ones in the same migration; connectors declare a `SettingsSchema` exposed by `IntegrationGetConnectorSettingsSchema`.
- 48d2b32: Sync sheds load under host memory pressure instead of only warning about it.

  `ResourcePressure` previously watched the V8 heap, which cannot see the memory that actually
  kills a sync: `--max-old-space-size` bounds old space only, while an HTTP response body lives in
  `Buffer`/`ArrayBuffer` — external, and counted in neither. A throttle watching the heap reads
  healthy right up to the kill. Measured on a 3,830 MB box: the kernel killed node at 3,478 MB RSS
  against a 1,964 MB heap ceiling — 1.8x — with heap usage unremarkable.

  It now also reads host RAM from `/proc/meminfo` (MemAvailable, not MemFree, which excludes
  reclaimable page cache and reads far tighter than what a process can obtain) and reports
  `ResidentFraction`. Where both thresholds trip, the worse of the two is reported under one code,
  so a caller has a single number to act on.

  `MemoryGovernor` decides and `RunMemoryControl` applies, split so the decision is testable without
  a live sync. The governor runs PER BATCH rather than between entity maps: a table fetching twelve
  consecutive 2,000-record pages allocates all of it without ever reaching a boundary, which is the
  difference between noticing and dying. One control per run, never shared — the engine is a
  singleton across concurrent syncs, so calibration held on it would let one connection's behaviour
  throttle another's.

  `AdaptiveConcurrency` gains `Hold()`/`Release()`: stop the cap GROWING without lowering it. The
  cheapest possible response — everything in flight keeps running and nothing new is admitted — so
  it costs no throughput. Without it the only options were "carry on" and "halve", and halving work
  that is already succeeding is a real cost paid for a problem holding would have solved.

  Memory pressure feeds the SAME AIMD signal a source rate-limit uses, so no per-connector tuning
  and no advance knowledge of which connector misbehaves is required: a connector returning 10x the
  requested batch costs 10x the memory, the reading notices, and the cap follows. The floor is 1, so
  a sync always makes progress rather than deadlocking on a full box.

  `ResourcePressureOutput` exposes `ResidentFraction`, `HostMemTotalMB` and `HostMemAvailableMB`.

  The governor judges pressure on the HOST — memory in use, `MemTotal - MemAvailable` — not this
  process's RSS, and sheds above 0.85 / releases below 0.75. RSS counts heap the deployment gave V8
  on purpose: with the heap sized at (RAM - 1 GB) x 0.70, a large workspace sits at 72.7% of RAM five
  minutes after a restart with nothing running, so a 0.70 trigger fired on ordinary work and a 0.55
  release line sat below the idle floor. It takes at most one step per run every 10 s
  (`DECISION_INTERVAL_MS`), whichever map reports, and under the release line gives one step back:
  `ReleaseAdmissions` lets the concurrency controller ramp again and the page doubles back to its
  configured size. Measured on a 825-table sync before this: five tables at 25 records a page for 75
  minutes while 711 never started. `EvaluatePressure` uses the same reading and line.

- 94e3a12: A sync's numbers, warnings and successes now correspond to what the run did: `RecordsSynced` counts records written (not created+updated+skipped+errored) and is finalised after the loop, so an object that completes in one page no longer sits at 0 forever; a discovery re-checks its connection before persisting and refuses when it has been deleted (which on the shared catalog used to succeed and overwrite the declared floor); discovery completion messages name the field counts, so a run that created 69 fields no longer reports "0 objects created, 0 updated"; repeated warnings are rolled up by code instead of burying a run under one cause, and the rollup keeps what each rolled-up occurrence reported; the batch apply and the schema evolution surface the declared-but-deactivated row warnings the single apply already had; the single apply reads `APIRestarted` from the pipeline, filters its fallback describe, and invalidates the catalog caches the batch always did; and the record-map read streams to its caller rather than holding every row of the table in memory.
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

- c8fb9d7: Keep the real row total where a variable `MaxRows` can be 1 (#6000). Run-history retention reads `keep + 1` runs and counts them, so `MJ_INTEGRATION_MAX_RUNS_PER_CI=1` prunes again. The list, view and filter record-set sources read two rows for a batch of one and keep the first, so the reported progress total stays the full count.
- 5ba9ce9: The discovery watchdog stops reporting work that is not running.

  `End` is called in a `finally`, so an in-flight entry survives its owner only when the owner never unwound at all — a process killed mid-discovery, or an await that neither settled nor rejected. The registry had no way to notice: the entry stayed, and every report line kept claiming `"Orders" 4211s still in flight`.

  That is the failure this class exists to prevent, pointed the other way. Its own doc argues a watchdog that under-reports what is in flight is worse than no watchdog, because the whole contract is that the report is true; a watchdog that OVER-reports sends an operator chasing a sample that stopped existing an hour ago.

  `Tick` now evicts entries older than `StaleAfterMs` (default one hour, `<= 0` disables) before building the report, so a single tick can never both describe an entry and bury it. Eviction is loud: a sample disappearing quietly would read as completion, which is the opposite of what happened, so each one is named along with how long it sat and what stage it died at.

  This is not a timeout and it cancels nothing. It only decides when the watchdog should stop asserting something it cannot know.

- Updated dependencies [0d81c53]
- Updated dependencies [1419ba7]
- Updated dependencies [a709bb6]
- Updated dependencies [39b35f1]
- Updated dependencies [e97d95c]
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
- Updated dependencies [1d6e3e8]
- Updated dependencies [d2db108]
- Updated dependencies [dfe40a4]
- Updated dependencies [d43d86e]
- Updated dependencies [a3539d2]
- Updated dependencies [db39145]
- Updated dependencies [41274aa]
- Updated dependencies [91cba84]
- Updated dependencies [b14c72f]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [c671f85]
- Updated dependencies [49f26d9]
- Updated dependencies [5e4205c]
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
- Updated dependencies [6dc3aa9]
- Updated dependencies [c87f87a]
- Updated dependencies [f4cd5fb]
- Updated dependencies [e1fd4c1]
- Updated dependencies [4248fb3]
- Updated dependencies [e1dd673]
- Updated dependencies [d29b5c2]
- Updated dependencies [59e32e0]
- Updated dependencies [d122a41]
- Updated dependencies [0a7c255]
- Updated dependencies [0adaf76]
- Updated dependencies [0ff7523]
- Updated dependencies [d86bcbc]
- Updated dependencies [307da67]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [d6b39c4]
- Updated dependencies [5f0baf7]
- Updated dependencies [f65fec7]
- Updated dependencies [ef43cf3]
- Updated dependencies [6e6e3f1]
- Updated dependencies [9b5b489]
- Updated dependencies [cb205de]
- Updated dependencies [b44c7cf]
- Updated dependencies [0c634ba]
- Updated dependencies [a6f8c1c]
- Updated dependencies [56d7614]
- Updated dependencies [223669e]
- Updated dependencies [683f652]
- Updated dependencies [914e6ff]
- Updated dependencies [a8be410]
- Updated dependencies [7316ac3]
- Updated dependencies [2274f42]
- Updated dependencies [9ce7cf4]
- Updated dependencies [0fb3649]
- Updated dependencies [131f3c4]
- Updated dependencies [2c38278]
- Updated dependencies [ccfd553]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [705ab4e]
- Updated dependencies [a7da50b]
- Updated dependencies [0f04590]
- Updated dependencies [5fed75a]
- Updated dependencies [4c0eaec]
- Updated dependencies [1cb1d52]
- Updated dependencies [f26084f]
- Updated dependencies [db39145]
- Updated dependencies [f48dffc]
- Updated dependencies [41c2c08]
- Updated dependencies [630bb88]
- Updated dependencies [e69634e]
- Updated dependencies [6779eed]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [29b6ec3]
- Updated dependencies [44faf83]
- Updated dependencies [17cc774]
- Updated dependencies [dae1d31]
- Updated dependencies [bfd67c6]
- Updated dependencies [80905a1]
- Updated dependencies [315e8f7]
- Updated dependencies [4c97994]
- Updated dependencies [397ae9a]
- Updated dependencies [08b3d7b]
- Updated dependencies [7e72c86]
- Updated dependencies [a17a228]
- Updated dependencies [6b08ebf]
- Updated dependencies [5fed75a]
- Updated dependencies [ee1f0d9]
- Updated dependencies [ce758af]
- Updated dependencies [89a5b59]
- Updated dependencies [1ea4085]
- Updated dependencies [aee2d53]
- Updated dependencies [8420f36]
- Updated dependencies [4ef13d6]
- Updated dependencies [25f7b82]
- Updated dependencies [8b90b41]
- Updated dependencies [104125c]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [d296edd]
- Updated dependencies [66fd011]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [509d2aa]
- Updated dependencies [68f5c01]
- Updated dependencies [196160a]
- Updated dependencies [5513c2a]
- Updated dependencies [90829e3]
- Updated dependencies [5986939]
- Updated dependencies [14c7719]
- Updated dependencies [48c974e]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [8c120db]
- Updated dependencies [9a2d7cc]
- Updated dependencies [3ab85f9]
- Updated dependencies [aac148b]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [36a3f9e]
- Updated dependencies [539dfe3]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [60bd774]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [ac18db8]
- Updated dependencies [35da130]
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
- Updated dependencies [ec97ad4]
- Updated dependencies [0e5a4cd]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [718b01c]
- Updated dependencies [57fea6a]
- Updated dependencies [374b1a4]
- Updated dependencies [2c590b0]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
- Updated dependencies [2854a2e]
- Updated dependencies [b0b2cc9]
- Updated dependencies [dc38250]
- Updated dependencies [49e0bd8]
  - @memberjunction/core-entities@6.2.0
  - @memberjunction/global@6.2.0
  - @memberjunction/core@6.2.0
  - @memberjunction/integration-engine-base@6.2.0
  - @memberjunction/integration-progress-artifacts@6.2.0
  - @memberjunction/integration-pk-classifier@6.2.0

## 6.2.0-edge.8

### Patch Changes

- 477b49b: A sync no longer keeps the response pages of a connector in memory after it has processed them.

  A connector that parses response text with a regex returns values that point into the page they came from, so keeping one value keeps the whole page. The engine kept three kinds of these values after their batch:
  - **Record IDs for orphan detection.** The ID of every record of an entity map stays in a Set until the map ends, so every page of the map stayed in memory until then.
  - **Samples of IDs that a later page serves again.** Up to 5 per entity map stay until the map ends, for the overlapping-pages warning.
  - **Samples of unmapped columns.** Up to 20 values per unmapped column stay in the run result until the run ends, for schema promotion. A column that is mostly empty takes its samples from many pages. A sample can also be an object or an array (for example, from an XML parser) that holds parsed strings.

  All three now keep a copy (`DetachString`; a plain object or array sample is parsed back from its JSON), so a page is released when its batch is done. On a production sync of wide objects (about 7 MB per page of 200 rows), these values kept more than 2 GB of pages in memory.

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
- Updated dependencies [539dfe3]
- Updated dependencies [ac18db8]
  - @memberjunction/core@6.2.0-edge.8
  - @memberjunction/core-entities@6.2.0-edge.8
  - @memberjunction/global@6.2.0-edge.8
  - @memberjunction/integration-engine-base@6.2.0-edge.8
  - @memberjunction/integration-pk-classifier@6.2.0-edge.8
  - @memberjunction/integration-progress-artifacts@6.2.0-edge.8

## 6.2.0-edge.7

### Minor Changes

- ccfd553: Integration GraphQL additions: `IntegrationStartSchemaRefresh` (detached discovery start returning a tailable run id), live `RecordsCreated/Updated/Errored/Skipped` that actually count, offset paging on sync history and run listing with per-entity counts recovered from the run artifact, `IntegrationGetActiveOperations`, and `IntegrationProbeCredentials` (tests credentials without persisting anything).

### Patch Changes

- 794660a: Discovery no longer caps a sampled string width at 4000 when twice the observed value exceeds it: past 2,000 observed characters it returns MAX, and `MergeLength` treats MAX as unbounded (1,001–2,000 observed keeps 4000, which holds 2–4x it); fixes that lived only in a deployed patch set — the first-discovery heal (now scoped to the objects it missed, reported as a warning if it fails, and reporting the first pass's counts), the run-boundary watermark pin, the prefetch-cache leak — are in source with pinning tests; a relative import without `.js` is a guarded boot error. A keyset scan whose page hits the fetch timeout is suspended for the run (no retry, no page-skip re-request stacked on the abandoned attempt) and resumes from its persisted key next run, where the page is retried; the record-map and run-detail saves enrol in an active write group like the entity saves. A run that leaves objects INCOMPLETE — suspended, aborted, pages skipped or overlapped, or short of the source's stated total — names them in its completion message after any error count, and the REST base now passes the API's stated total out as `SourceTotalRecords`.
- 4283a82: `SafeExpressionEvaluator` now allowlists identifiers instead of denying a fixed list, and field-rule / integration formulas go through the same screen before they compile (#5569, CodeQL #183, #184, #185).
  - **Identifiers.** A free name must be an evaluation-context key, an arrow-function parameter in scope, `undefined`/`NaN`/`Infinity`, or an approved global (`APPROVED_EXPRESSION_GLOBALS`) used as a call. `fetch`, `setTimeout` and every other host global are refused, as are approved globals used as values or callbacks (`Math.PI`, `items.map(Number)`, `Object.assign`).
  - **Callbacks.** `.some()`, `.every()`, `.find()`, `.filter()`, `.map()` and `.reduce()` take only an inline arrow function. Arrow functions are not allowed anywhere else. `JSON.parse`/`JSON.stringify` take only a literal or array literal as the reviver/replacer.
  - **Context keys** must match `/^[A-Za-z_$][\w$]*$/`; any other key fails the evaluation. Function-valued properties of class instances are dropped from the cloned context.
  - **New API.** `SafeExpressionEvaluator.ScreenExpression(expression, allowedIdentifiers)` screens without compiling. `ValidateSyntax` takes optional `contextKeys`.
  - **Formulas.** `FieldTransformEngine` screens `formula` and `custom` expressions with `value` and `fields` as the only names. A rejected expression throws `Expression rejected: ...` and is handled by the step's `OnError` policy like a compile error.
  - **Methods.** Added pure string/array/number methods to the safe-method list: `split`, `slice`, `substring`, `join`, `concat`, `charAt`, `at`, `padStart`, `padEnd`, `toFixed`, `toPrecision`.
  - Unbalanced-parenthesis errors are reported only when the expression fails to parse, so a parenthesis inside a string literal no longer rejects it.
  - Tests in `ai-core-plus` and `integration-engine` updated for the new rules (approved namespace methods are no longer readable as values; a malformed custom expression is now refused by the screen before `Function` is reached).

- d659bb2: `ActionMetadataGenerator` writes a `primaryKey` on every generated Action, Action Param and Action Result Code. Before, its records carried only `fields`, so `mj sync push` inserted every action again on each push of regenerated metadata. A new optional `ExistingActionRecords` config takes the previously generated records and reuses their IDs: actions match by `Name`, params by `Name` + `Type`, result codes by `ResultCode`. A regenerated file then updates the rows it created before. No ID is handed out twice.
- 2c38278: `IntegrationEngineBase` no longer loads `MJ: Company Integration Field Maps` at startup. A consumer reads the field maps of one entity map on demand with `LoadFieldMapsForEntityMap(entityMapID, contextUser?, provider?)`.

  The engine is `@RegisterForStartup`, so every server process and every browser tab loaded the whole field-map table. A deployment with about 86,000 field maps read about 88 MB per load. That result is larger than the per-entry cache limit, so it was never cached and every load went back to the database. On a production API each load blocked the event loop for 9 to 13 seconds. The only reader, the integration mapping workspace, reads one entity map at a time.
  - Removed from `IntegrationEngineBase`: the `FieldMaps` getter, `GetFieldMapsForEntityMap`, and the `FieldMaps` option of `SeedForTesting`.
  - Removed from `IntegrationEngine`: the `FieldMaps` pass-through. `GetFieldMapsForEntityMap` is replaced by `LoadFieldMapsForEntityMap(entityMapID, contextUser?)`.
  - `IntegrationDataService.LoadFieldMaps` reads through `LoadFieldMapsForEntityMap` and now uses the provider it is given.
  - `LoadFieldMapsForEntityMap` throws when the read fails, so a failed read is not taken for an entity map with no field maps.

- 9a2d7cc: RunView's `TotalRowCount` contract is now explicit: a number is always a real total, and `undefined` means the caller passed `SkipTotalRowCount: true`.

  **Contract change.** `RunViewResult.TotalRowCount` is now optional (`TotalRowCount?: number`). With `SkipTotalRowCount: true` it is always `undefined`, including on a page that was not full, where it used to be the number of rows returned. A caller that needs a total must not pass the flag. Strict TypeScript consumers that read the field will see a compile error; a call without the flag always gets a number, so `?? 0` is safe there. `ResultType: 'count_only'` ignores the flag and always counts.

  `MaxRows: 1` is no longer special-cased: a full page of one row now runs the same count as any other full page and reports the real total. Callers that only read `Results` should pass `SkipTotalRowCount: true` to avoid that second query; about 270 such reads in this repo now do. `SkipTotalRowCount` is now sent over GraphQL, so browser callers can use it too.

- 3f92ec2: Sync lifecycle: `IntegrationGetResourcePressure` plus run warnings before a host runs out of memory or disk; deactivating a connection pauses its schedules, requests cancel of an in-flight sync and refuses refresh/evolution with a named reason; schema evolution offers accumulated custom columns and materialises accepted ones in the same migration; connectors declare a `SettingsSchema` exposed by `IntegrationGetConnectorSettingsSchema`.
- 48d2b32: Sync sheds load under host memory pressure instead of only warning about it.

  `ResourcePressure` previously watched the V8 heap, which cannot see the memory that actually
  kills a sync: `--max-old-space-size` bounds old space only, while an HTTP response body lives in
  `Buffer`/`ArrayBuffer` — external, and counted in neither. A throttle watching the heap reads
  healthy right up to the kill. Measured on a 3,830 MB box: the kernel killed node at 3,478 MB RSS
  against a 1,964 MB heap ceiling — 1.8x — with heap usage unremarkable.

  It now also reads host RAM from `/proc/meminfo` (MemAvailable, not MemFree, which excludes
  reclaimable page cache and reads far tighter than what a process can obtain) and reports
  `ResidentFraction`. Where both thresholds trip, the worse of the two is reported under one code,
  so a caller has a single number to act on.

  `MemoryGovernor` decides and `RunMemoryControl` applies, split so the decision is testable without
  a live sync. The governor runs PER BATCH rather than between entity maps: a table fetching twelve
  consecutive 2,000-record pages allocates all of it without ever reaching a boundary, which is the
  difference between noticing and dying. One control per run, never shared — the engine is a
  singleton across concurrent syncs, so calibration held on it would let one connection's behaviour
  throttle another's.

  `AdaptiveConcurrency` gains `Hold()`/`Release()`: stop the cap GROWING without lowering it. The
  cheapest possible response — everything in flight keeps running and nothing new is admitted — so
  it costs no throughput. Without it the only options were "carry on" and "halve", and halving work
  that is already succeeding is a real cost paid for a problem holding would have solved.

  Memory pressure feeds the SAME AIMD signal a source rate-limit uses, so no per-connector tuning
  and no advance knowledge of which connector misbehaves is required: a connector returning 10x the
  requested batch costs 10x the memory, the reading notices, and the cap follows. The floor is 1, so
  a sync always makes progress rather than deadlocking on a full box.

  `ResourcePressureOutput` exposes `ResidentFraction`, `HostMemTotalMB` and `HostMemAvailableMB`.

  The governor judges pressure on the HOST — memory in use, `MemTotal - MemAvailable` — not this
  process's RSS, and sheds above 0.85 / releases below 0.75. RSS counts heap the deployment gave V8
  on purpose: with the heap sized at (RAM - 1 GB) x 0.70, a large workspace sits at 72.7% of RAM five
  minutes after a restart with nothing running, so a 0.70 trigger fired on ordinary work and a 0.55
  release line sat below the idle floor. It takes at most one step per run every 10 s
  (`DECISION_INTERVAL_MS`), whichever map reports, and under the release line gives one step back:
  `ReleaseAdmissions` lets the concurrency controller ramp again and the page doubles back to its
  configured size. Measured on a 825-table sync before this: five tables at 25 records a page for 75
  minutes while 711 never started. `EvaluatePressure` uses the same reading and line.

- 94e3a12: A sync's numbers, warnings and successes now correspond to what the run did: `RecordsSynced` counts records written (not created+updated+skipped+errored) and is finalised after the loop, so an object that completes in one page no longer sits at 0 forever; a discovery re-checks its connection before persisting and refuses when it has been deleted (which on the shared catalog used to succeed and overwrite the declared floor); discovery completion messages name the field counts, so a run that created 69 fields no longer reports "0 objects created, 0 updated"; repeated warnings are rolled up by code instead of burying a run under one cause, and the rollup keeps what each rolled-up occurrence reported; the batch apply and the schema evolution surface the declared-but-deactivated row warnings the single apply already had; the single apply reads `APIRestarted` from the pipeline, filters its fallback describe, and invalidates the catalog caches the batch always did; and the record-map read streams to its caller rather than holding every row of the table in memory.
- c8fb9d7: Keep the real row total where a variable `MaxRows` can be 1 (#6000). Run-history retention reads `keep + 1` runs and counts them, so `MJ_INTEGRATION_MAX_RUNS_PER_CI=1` prunes again. The list, view and filter record-set sources read two rows for a batch of one and keep the first, so the reported progress total stays the full count.
- Updated dependencies [1419ba7]
- Updated dependencies [c93c0f8]
- Updated dependencies [ecf36eb]
- Updated dependencies [91cba84]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [c8c48e1]
- Updated dependencies [3bace5a]
- Updated dependencies [f4cd5fb]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [d6b39c4]
- Updated dependencies [f65fec7]
- Updated dependencies [0fb3649]
- Updated dependencies [2c38278]
- Updated dependencies [ccfd553]
- Updated dependencies [4c0eaec]
- Updated dependencies [6779eed]
- Updated dependencies [397ae9a]
- Updated dependencies [89a5b59]
- Updated dependencies [4ef13d6]
- Updated dependencies [8b90b41]
- Updated dependencies [509d2aa]
- Updated dependencies [14c7719]
- Updated dependencies [9a2d7cc]
- Updated dependencies [36a3f9e]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
- Updated dependencies [aca4317]
- Updated dependencies [b0b2cc9]
  - @memberjunction/global@6.2.0-edge.7
  - @memberjunction/core-entities@6.2.0-edge.7
  - @memberjunction/core@6.2.0-edge.7
  - @memberjunction/integration-engine-base@6.2.0-edge.7
  - @memberjunction/integration-progress-artifacts@6.2.0-edge.7
  - @memberjunction/integration-pk-classifier@6.2.0-edge.7

## 6.2.0-edge.6

### Patch Changes

- b1295d2: Discovery stops for memory instead of being killed, and no longer has to hold the whole catalog to finish.
  - **A memory budget beside the time budget.** Introspect and PK classification stop taking on new work when the V8 heap reaches `HEAP_STOP_FRACTION` of its limit or resident memory reaches `RSS_STOP_FRACTION` of the box, keep what they gathered, and report `HOST_MEMORY_PRESSURE`. PK classification refreshes only the catalog (not every engine dataset) and yields to the collector every 25 objects. A discovery sample never requests a page larger than its target.
  - **An absolute heap floor.** `heap_size_limit` includes a fixed ~192 MB young-generation reserve that live data never occupies, so a fraction of it alone sits above V8's real abort line on any heap under ~2.4 GB. The heap gate also stops when no more than `HEAP_STOP_MIN_HEADROOM_BYTES` (320 MB) remain; large heaps are unaffected.
  - **Streaming introspection.** `IntrospectSchemaOptions.OnObject` lets a caller take each object as a base connector builds it (`SourceSchemaInfo.Streamed` says it did). The creation pipeline uses it to sample and persist each object as it is produced, carrying only object names to a final pass that retires absent objects — so peak memory is one object, not the catalog. `PersistDiscoveredSchema` gains `DeactivateAbsentObjects` / `DeactivateAbsentFields`, each defaulting to `DeactivateAbsent`. Connectors whose `IntrospectSchema` does not forward the option behave exactly as before.

- 420fc02: Discovery no longer persists an object with no fields. Two independent routes led there, both ending with an object that maps to nothing and syncs nothing, while the run reported a sample that had succeeded.
  - **A runtime-discovered object was never sampled at all.** `BaseRESTIntegrationConnector.DiscoverySampleRecordStream` opened by resolving the object from the engine cache, and that lookup throws when the object has no persisted row. Sampling is what decides what the row will contain, so it necessarily runs before the row exists: the throw fired on the first line, before the connector was consulted, and unwound into the failure fallback. The whole sampling chain therefore ran with zero records for precisely the objects discovery exists to learn — no statistical primary key, no observed column widths. The lookup is now optional. A missing row disqualifies only the record-constrained sampler, which reads the object's API path and ID; the generic `FetchChanges` loop needs neither and hands routing to the connector, which owns first contact with an object the catalog has never seen. Deadline and watchdog forwarding on that route are unchanged.
  - **An empty source table produced a fieldless object.** A sample returns zero fields whenever it saw zero records, which is the ordinary state of an empty table rather than a malfunction — so it never threw, never took the existing fallback, and the empty result was written out verbatim as the object's schema. Because discovery does not re-run on its own, the emptiness of a table at one moment became a permanent property of the schema, even though the connector's describe surface knew the columns throughout. `StageIntrospect` now consults that describe surface as a last resort before persisting an object with no fields, and reports it on the existing `discover-fields-fallback` channel so a discovery that learned nothing stays distinguishable from one that succeeded.

    The backstop is deliberately placed at the point of persistence and gated on there being no declared fields either, because zero fields is also a _designed_ outcome: a composition child whose parent tuple is unknowable adjourns to declared-only fields on purpose. Only the two paths where the sample is the sole source of fields — a runtime-discovered object, and a name-only declaration — can reach the backstop; an object that declared fields keeps them and merges exactly as before.

- f68e17b: The discovery run deadline — the outermost bound, and the only one that can fail a whole run — is configurable per connection and defaults to 12 hours. Resolution order is the explicit `RunDeadlineMs` argument, then the connection's `Configuration.runDeadlineMs`, then `MJ_INTEGRATION_RUN_DEADLINE_MS`, then the default; `0` disables the ceiling, and a negative, non-numeric or malformed value falls through rather than disabling it. The default was 45 minutes, which failed large catalogs mid-introspection and discarded everything gathered; the ceiling exists to release a run that has hung, not to bound one that is merely big.
- a1a7e2c: Schema evolution acts on the watermark-field change it already detects, and the remaining bare RSU pipeline calls retry.

  **A watermark-field change now resets the watermark (MJ-RUN-37).**

  When a connector upgrade moves an object's incremental cursor to a different source column, `IntegrationSchemaSync.UpsertObject` has always overlaid `IntegrationObject.IncrementalWatermarkField` and recorded `'IncrementalWatermarkField'` on a local `changes` array. Nothing consumed that array. The schema evolution's `changedObjects` — the only input to `ResetPullWatermarks` — was built from a physical column diff and a field-map add/disable, and a cursor swap produces neither: no column moves and no field map changes. So the object read as unchanged, its Pull watermark survived, and the next incremental sync applied the OLD column's stored value as a lower bound on the NEW one.

  Where the new column sorts later than the old one, every row below that value is filtered out at the source and never fetched again. Nothing reports it. On an incremental the source returns a total consistent with the filter it was handed, so the run's fetch-integrity check sees fetched equal to expected and closes clean — the defect produces silent, permanent absence rather than an error or a duplicate.

  The fix is wiring, not detection. `ObjectMergeLog` now carries the `ChangedAttributes` the persist layer already computed, and `IntegrationSchemaEvolution` consumes it through a new pure helper, `ObjectsWithWatermarkFieldChange`, so such an object is marked changed and its Pull watermark is reset exactly as a column change already does. The helper is scoped to the evolution's CONTINUING entity maps and excludes newly-created objects, so it cannot inflate the change set (and therefore `HasChanges`, and therefore a full re-fetch) with objects nothing can act on.

  `SupportsIncrementalSync` is deliberately NOT covered: the persist layer never writes that column on an existing row, so there is no detected change to consume. Making it work is a detection change, not a wiring one.

  **The remaining bare `RunPipelineBatch` calls retry (MJ-APPLY-6 residual).**

  `SchemaBuilder.RunSchemaPipeline` already states the reason: the pipeline's expensive middle steps (`ExecuteMigration`, `RunCodeGen`, `CompileTypeScript`, `RestartMJAPI`) fail transiently, `RunPipelineBatchWithRetry` whitelists exactly those and refuses to replay once anything has been applied, and "the callers simply never used it". Three of the four remaining bare call sites now do: `IntegrationApplySchemaBatch` (parity with its single-connector sibling, which retries), `IntegrationSchemaEvolution`, and the post-sync `CustomColumnPromoter` (which runs unattended, mid-sync, where a dropped promotion is invisible).

  `RunRuntimeSchemaUpdateBatch` deliberately keeps the bare call, now with the reason stated in the code: it replays CALLER-AUTHORED SQL, and `executeMigration` is not transactional — it issues one `ExecuteSQL` per GO/statement chunk, so a migration that fails on a later chunk leaves earlier chunks committed while the step records `failed`, which is exactly the state a replay reads as safe. For SchemaBuilder-generated DDL that risk is accepted upstream; for arbitrary operator SQL it is not.

- 315e8f7: Per-connection integration catalog, engine half: a resolution API and catalog scope (`WithCatalogScope`/`RunInCatalogScope`), a `CatalogSource` flag (`Shared` | `PerConnection`, per connection or via `MJ_INTEGRATION_CATALOG_SOURCE`), and a catalog writer that persists discovery into the connection's own rows and rebases them from the declared definition. Flag off is byte-identical behaviour. `MJ_INTEGRATION_CATALOG_STRICT=1` makes the declared catalog read-only at runtime. The per-connection rows are never loaded at boot: a catalog scope loads its connection's objects and a narrow dependency-edge set, and field rows are warmed per object into a row-bounded cache that the sync loop warms and pins around each entity map. Catalog reads made during a run (the scope's loads, the catalog store, the catalog writer) bypass the query-result cache, whose entries for these entities are not invalidated by the run's own writes.
- 0a348e2: `RunViewParams.SkipTotalRowCount` — an explicit caller opt-out of the extra COUNT round trip. A row-limited read that comes back exactly full runs the count SQL as a second, sequential query, and a paginated read counts up front; a caller that only consumes `Results` can now skip both. (`next` already skips the full-page count for a `MaxRows: 1` probe; this covers every other read that never reads `TotalRowCount`.) With the flag, `TotalRowCount` is the number of rows returned; `count_only` ignores it. Calls with the flag get their own RunView cache slot (`strc:1`), so a counted and an uncounted result are never served for each other. The integration engine's per-record match lookups set it explicitly.
- 5ba9ce9: The discovery watchdog stops reporting work that is not running.

  `End` is called in a `finally`, so an in-flight entry survives its owner only when the owner never unwound at all — a process killed mid-discovery, or an await that neither settled nor rejected. The registry had no way to notice: the entry stayed, and every report line kept claiming `"Orders" 4211s still in flight`.

  That is the failure this class exists to prevent, pointed the other way. Its own doc argues a watchdog that under-reports what is in flight is worse than no watchdog, because the whole contract is that the report is true; a watchdog that OVER-reports sends an operator chasing a sample that stopped existing an hour ago.

  `Tick` now evicts entries older than `StaleAfterMs` (default one hour, `<= 0` disables) before building the report, so a single tick can never both describe an entry and bury it. Eviction is loud: a sample disappearing quietly would read as completion, which is the opposite of what happened, so each one is named along with how long it sat and what stage it died at.

  This is not a timeout and it cancels nothing. It only decides when the watchdog should stop asserting something it cannot know.

- Updated dependencies [4c6a28b]
- Updated dependencies [cc36de5]
- Updated dependencies [709de1a]
- Updated dependencies [d43d86e]
- Updated dependencies [1090caa]
- Updated dependencies [f2248d5]
- Updated dependencies [0ff7523]
- Updated dependencies [cb205de]
- Updated dependencies [914e6ff]
- Updated dependencies [f26084f]
- Updated dependencies [dae1d31]
- Updated dependencies [315e8f7]
- Updated dependencies [4c97994]
- Updated dependencies [d296edd]
- Updated dependencies [6a5fb64]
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
  - @memberjunction/core-entities@6.2.0-edge.6
  - @memberjunction/core@6.2.0-edge.6
  - @memberjunction/global@6.2.0-edge.6
  - @memberjunction/integration-engine-base@6.2.0-edge.6
  - @memberjunction/integration-progress-artifacts@6.2.0-edge.6
  - @memberjunction/integration-pk-classifier@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

- 9c2a051: Fix "Maximum call stack size exceeded" in the full-sync orphan sweep and full push on large record maps. The record-map loader set `IgnoreMaxRows`, which also drops `MaxRows`, so its first "page" was the whole map (~126k rows on one HubSpot portal) and `rows.push(...page)` overflowed the stack. It now pages at `MaxRows` and appends without spreading.
- Updated dependencies [0d81c53]
- Updated dependencies [39b35f1]
- Updated dependencies [3080e83]
- Updated dependencies [c159e2f]
- Updated dependencies [29129bd]
- Updated dependencies [db39145]
- Updated dependencies [b14c72f]
- Updated dependencies [5e4205c]
- Updated dependencies [81aea34]
- Updated dependencies [ac9b00b]
- Updated dependencies [5465489]
- Updated dependencies [d29b5c2]
- Updated dependencies [0c634ba]
- Updated dependencies [223669e]
- Updated dependencies [2274f42]
- Updated dependencies [5fed75a]
- Updated dependencies [1cb1d52]
- Updated dependencies [db39145]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [7e72c86]
- Updated dependencies [5fed75a]
- Updated dependencies [ce758af]
- Updated dependencies [8420f36]
- Updated dependencies [8c120db]
- Updated dependencies [3ab85f9]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [5f707d1]
- Updated dependencies [dc38250]
  - @memberjunction/core-entities@6.2.0-edge.5
  - @memberjunction/core@6.2.0-edge.5
  - @memberjunction/global@6.2.0-edge.5
  - @memberjunction/integration-engine-base@6.2.0-edge.5
  - @memberjunction/integration-pk-classifier@6.2.0-edge.5
  - @memberjunction/integration-progress-artifacts@6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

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

- Updated dependencies [a709bb6]
- Updated dependencies [432cb73]
- Updated dependencies [1d6e3e8]
- Updated dependencies [49f26d9]
- Updated dependencies [7384dd6]
- Updated dependencies [88e6902]
- Updated dependencies [6dc3aa9]
- Updated dependencies [c87f87a]
- Updated dependencies [0a7c255]
- Updated dependencies [d86bcbc]
- Updated dependencies [7316ac3]
- Updated dependencies [08b3d7b]
- Updated dependencies [1ea4085]
- Updated dependencies [aee2d53]
- Updated dependencies [25f7b82]
- Updated dependencies [90829e3]
- Updated dependencies [aac148b]
- Updated dependencies [d52f9ba]
- Updated dependencies [0e5a4cd]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [57fea6a]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
  - @memberjunction/core-entities@6.2.0-edge.4
  - @memberjunction/core@6.2.0-edge.4
  - @memberjunction/global@6.2.0-edge.4
  - @memberjunction/integration-engine-base@6.2.0-edge.4
  - @memberjunction/integration-pk-classifier@6.2.0-edge.4
  - @memberjunction/integration-progress-artifacts@6.2.0-edge.4

## 6.2.0-edge.3

### Patch Changes

- Updated dependencies [25bb295]
- Updated dependencies [dfe40a4]
- Updated dependencies [131f3c4]
- Updated dependencies [0f04590]
- Updated dependencies [41c2c08]
- Updated dependencies [29b6ec3]
- Updated dependencies [66fd011]
- Updated dependencies [196160a]
- Updated dependencies [60bd774]
- Updated dependencies [35da130]
- Updated dependencies [28c92e0]
- Updated dependencies [ec97ad4]
- Updated dependencies [49e0bd8]
  - @memberjunction/core-entities@6.2.0-edge.3
  - @memberjunction/global@6.2.0-edge.3
  - @memberjunction/core@6.2.0-edge.3
  - @memberjunction/integration-engine-base@6.2.0-edge.3
  - @memberjunction/integration-pk-classifier@6.2.0-edge.3
  - @memberjunction/integration-progress-artifacts@6.2.0-edge.3

## 6.2.0-edge.2

### Patch Changes

- Updated dependencies [e97d95c]
- Updated dependencies [2552b1e]
- Updated dependencies [21f9e15]
- Updated dependencies [4248fb3]
- Updated dependencies [0adaf76]
- Updated dependencies [ef43cf3]
- Updated dependencies [b44c7cf]
- Updated dependencies [705ab4e]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [5986939]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [369e229]
- Updated dependencies [d13cf6b]
- Updated dependencies [2854a2e]
  - @memberjunction/core@6.2.0-edge.2
  - @memberjunction/core-entities@6.2.0-edge.2
  - @memberjunction/global@6.2.0-edge.2
  - @memberjunction/integration-engine-base@6.2.0-edge.2
  - @memberjunction/integration-pk-classifier@6.2.0-edge.2
  - @memberjunction/integration-progress-artifacts@6.2.0-edge.2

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
- Updated dependencies [307da67]
- Updated dependencies [a7da50b]
- Updated dependencies [17cc774]
- Updated dependencies [80905a1]
- Updated dependencies [6b08ebf]
  - @memberjunction/core-entities@6.2.0-edge.1
  - @memberjunction/core@6.2.0-edge.1
  - @memberjunction/global@6.2.0-edge.1
  - @memberjunction/integration-progress-artifacts@6.2.0-edge.1
  - @memberjunction/integration-engine-base@6.2.0-edge.1
  - @memberjunction/integration-pk-classifier@6.2.0-edge.1

## 6.2.0-edge.0

### Patch Changes

- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
- Updated dependencies [7be1684]
- Updated dependencies [e1fd4c1]
- Updated dependencies [d122a41]
- Updated dependencies [6e6e3f1]
- Updated dependencies [9b5b489]
- Updated dependencies [683f652]
- Updated dependencies [a8be410]
- Updated dependencies [f48dffc]
- Updated dependencies [630bb88]
- Updated dependencies [44faf83]
- Updated dependencies [bfd67c6]
- Updated dependencies [a17a228]
- Updated dependencies [ee1f0d9]
- Updated dependencies [104125c]
- Updated dependencies [5513c2a]
- Updated dependencies [8a5d2c0]
- Updated dependencies [2c590b0]
  - @memberjunction/core-entities@6.2.0-edge.0
  - @memberjunction/core@6.2.0-edge.0
  - @memberjunction/integration-engine-base@6.2.0-edge.0
  - @memberjunction/integration-pk-classifier@6.2.0-edge.0
  - @memberjunction/integration-progress-artifacts@6.2.0-edge.0
  - @memberjunction/global@6.2.0-edge.0

## 6.1.0

### Minor Changes

- a59e52d: Discovery can recognise a rate limit again — its throttle test could never return true.

  `IntrospectSchema` fans describes out to 8 concurrent and feeds each outcome to an AIMD controller that cuts the in-flight cap when an item reports `throttled`. It decided that by asking one question:

  ```ts
  return { ok: false, throttled: this.ExtractRetryAfterMs(err) !== undefined };
  ```

  and the base `ExtractRetryAfterMs` returned `undefined` unconditionally. So for any connector that did not override it — and for any error an overriding connector could not parse — the expression was `undefined !== undefined`, permanently false. The fan-out stayed at 8 straight through the vendor saying to slow down.

  Two changes, both in the base class so every connector inherits them:
  - **Classifier fallback.** The throttle test now falls back to `ClassifyError`, which reads the error's own text (`rate limit` / `throttl` / `429`) — the same classifier the sync fetch path already uses for exactly this decision. A connector's parsed value still wins when it has one; this is the floor beneath it. A throttled describe also emits an `introspect.object.throttled` event, so backing off is visible rather than inferred.
  - **`ExtractRetryAfterMs` reads the standard header by default.** `Retry-After` (RFC 9110 §10.2.3) in both delay-seconds and HTTP-date forms, from headers on the error, on `error.response`, or one level into `error.cause`. Values are bounded at 5 minutes, so a vendor returning a Unix timestamp as delay-seconds cannot freeze the token bucket for millennia; anything unusable falls back to the limiter's own decrease. Deliberately not a message-text parser — inventing a delay is worse than having none, so prose signals stay the connector's job.

  Connectors that already override `ExtractRetryAfterMs` keep their own parsing and are unaffected by the new default; they gain only the classifier floor for errors their parser returns nothing for.

  Ordinary describe failures are still not throttles: cutting concurrency on every error would make a permissions problem look like a rate limit.

- 711c208: Durable sync runs: lease/fence run ownership, DB-backed cancellation and progress, and an opt-in worker mode.

  A sync run is now owned by exactly one process for the life of its lease. `MJ: RSU Pending Work` records the queue, and each run carries an owner token, lease expiry, heartbeat, and fence token, so a stalled or killed process releases its work instead of stranding it, and a resumed process cannot write through a newer owner's fence. Cancellation and progress move through the database rather than in-process state, so either is observable and actionable from any process. The engine no longer shares a single provider across concurrent runs — each run carries its own through an `AsyncLocalStorage` context — and run history is pruned to `MJ_INTEGRATION_MAX_RUNS_PER_CI`.

  RSU post-restart work moves the same way: `RuntimeSchemaManager` now registers it as `MJ: RSU Pending Work` rows instead of `.rsu_pending` files that were deleted as they were read, so a crash mid-consumption leaves visible, resumable work rather than losing it silently. Registration failures are reported on the pipeline result — a migration whose post-restart work never persisted no longer reports success, since the restart discards that work.

  **Additive on the public API.** Reading progress and requesting cancellation now hit the database, which cannot be done from a synchronous method, so they ship under new names: `IntegrationEngine.GetSyncProgressAsync()` and `IntegrationEngine.CancelSyncAsync()`. The three published statics they supersede — `GetSyncProgress`, `CancelSync`, `GetAllSyncProgress` — keep their exact original signatures so a consumer taking this minor upgrade still compiles. They are marked `@deprecated` and are no longer functional, because the in-process map they read no longer exists; each logs once naming its replacement, and each returns the value that previously meant "nothing to report" (`undefined`, `false`, empty map) rather than pretending to have succeeded.

  `RuntimeSchemaManager`'s pending-work entry points follow the same rule, since it too is exported from a published package. `ReadAndClearPendingWork()` keeps its zero-argument signature, warns once, and returns an empty array. `WritePendingWork(data)` keeps compiling — its new `contextUser` parameter is optional — but the one-argument form throws rather than returning a fabricated ID, because a durability queue that silently discards work is worse than one that fails loudly. Both replacements, `ReadPendingWork()` and `WritePendingWork(data, contextUser)`, are named in the messages.

  **One caveat on "additive", for TypeScript consumers.** The paragraph above concerns the deprecated statics. The `Status` value list itself is a different matter: it widens from five values to seven (`Queued`, `Cancelled`), and CodeGen turns a CHECK constraint into a literal union. Widening a union a consumer _reads_ is source-breaking in two patterns — assigning `run.Status` into a narrower hand-written type, and an exhaustive `switch` with no `default` and a declared return type. That is not hypothetical: the Integration dashboard in this repo carried two hand-copied `Status` unions and both had already fallen behind `Queued`. Consumers on those patterns will need one edit; the fix in both cases is to derive the type from the entity (`MJCompanyIntegrationRunEntity['Status']`) rather than restate it, which is what this PR does to the dashboard.

  **Two behaviour changes that are not compile breaks but are observable.** A cancelled run now reports `Cancelled` rather than `Failed`, so anything keyed on `Status='Failed'` — external dashboards, alerts, error-rate SLOs — will report fewer errors than before. And cancellation is now resumable, so "cancel, then re-run to re-pull" no longer re-fetches the window before the cancel point; that needs an explicit full sync.

  **`Cancelled` is now a run status.** `CK_CompanyIntegrationRun_Status` gains it alongside `Queued`, so a deliberately-stopped run records itself instead of being finalized as `Failed` with an explanatory `ErrorLog` — which meant every health, cadence, and error-rate consumer booked operator cancellations as errors unless it string-matched that text. `RunOwnershipService.Release` now takes a `TerminalRunStatus` (`Extract`-ed from the entity's own union, so the terminal subset can never drift from the CHECK constraint), and the Integration dashboard's status colours, icons, activity filter and KPIs handle both new values — its two hand-copied status unions are replaced with indexed access to the entity, which is also how they had already fallen behind `Queued`.

  **A cancelled sync no longer repeats its work on resume.** Stopping mid-fetch logged `— saving watermark`, but only keyset connectors actually persisted a position; a watermark-based connector saved nothing, so the next incremental re-fetched everything back to the last clean run. Measured on a 2,000-record source cancelled at 1,400: the following incremental processed 1,750 records (resuming from 250) where it now processes 600. The max watermark seen is persisted whenever whole batches completed and no page was skipped — never wall-clock `now`, since partial coverage must not advance past the point actually reached, and never when a page was skipped, because that leaves a hole behind the watermark.

  **Sync options survive a process death.** The run row now records its options (the shape `EnqueueSync` already wrote), and `ResumeOrphanedSyncs` reads them back, so an adopted run finishes what was asked for. Previously the resume rebuilt config from the `CompanyIntegration` alone: a `FullSync` that lost its owner resumed as an _incremental_, re-fetched nothing, and reported `Success` — the opposite of why a full sync is requested. The resumed run also reports its real trigger type rather than a hardcoded `Scheduled`.

  The worker's startup line moves from verbose-only to standard log level. `Stop()` already logged at standard level, so logs showed a worker stopping that never started, and there was no way to confirm from logs that a process was in worker mode.

- 9cd81ca: Integration apply path: stop record-map write amplification, surface pagination violations, and stop blocking the connection wizard on a schema refresh.

  `MJ: Company Integration Record Maps` is the highest-volume table the sync path writes — one row per external record ever mapped, re-touched every sync — and unlike its run-log siblings it still shipped with `TrackRecordChanges = 1`, so every mapping upsert also wrote a `RecordChange` row and doubled a sync's write volume. Nothing reads that history: the mapping row is the current state, and operators audit a sync through the per-run artifact stream. Change tracking is now off for that entity; existing history rows are left in place. Separately, a connector returning an oversized batch (a pagination-contract violation) is now reported rather than absorbed silently, and `IntegrationUpdateConnection` can launch its schema refresh without waiting on it.

  `MJCompanyIntegrationEntityServer` gains `SuppressActivationSchemaRefresh`, a transient opt-out that stops the activation (`IsActive` false→true) schema refresh from running inside `Save()` when the caller is going to run it itself. `IntegrationCreateConnection` sets it for `awaitSchemaRefresh: false`, which makes that flag actually non-blocking on create — previously the Save-side refresh ran first and awaited, so the mutation paid a full live introspect regardless — and moves the introspect after the connection test, so a connection rejected by that test is rolled back without having written IntegrationObject rows. Default false, so every other activation path is unchanged.

  `IntegrationConnectorCreationPipeline.Run()` now honours a caller-supplied `RunID` even when it coalesces onto an already-running or just-completed run for the same CompanyIntegration. Previously the supplied ID was silently discarded, so a caller that had already handed it to a client as "the run to tail" left that client polling a run directory that was never created — `IntegrationTailRunEvents` answering "Run not found" forever, which is indistinguishable from "hasn't started yet". A coalesced call now publishes a terminal alias run under the requested ID that mirrors the served run's outcome and names it, so the ID is always tailable.

- a04d5c9: A restart no longer turns concurrent syncs into a queue.

  Syncs are **started** concurrently — `processRSUPendingWork` launches each connector's `RunSync` without awaiting it — and were **resumed** serially: `ResumeOrphanedSyncs` awaited `ExecuteEntityMaps` + `FinalizeRun` inside its loop. So a restart silently converted a parallel workload into a queue ordered by whatever `RunView` happened to return, and the slowest connector became a head-of-line block for every other connector on the workspace. If it never finished, they never started.

  Observed live: a restart orphaned three syncs. One resumed and was still running five hours later; the other two (99,463 and 13,238 rows) never began. Nothing in the logs said so, because nothing had failed — they had never been reached. From outside the process a queued run and a crashed one are indistinguishable: `IsInFlight: true`, `CompletedAt: null`, counters frozen at the instant of the restart. The absence of an error is the only tell.

  The loop body is now `ResumeOneOrphanedRun` (line-for-line unchanged), run through a bounded pool. What is **not** parallelised: the write section stays serialized by `runWriteExclusive` — all maps share one provider connection with singular transaction state — and per-CompanyIntegration exclusion stays via the `activeSyncs` lock each resume takes. What overlaps is what overlapped before the restart: different connectors waiting on different sources.

  Bounded (default 4, `MJ_RESUME_CONCURRENCY` to override) rather than unbounded, because a workspace is one Node process: concurrency buys overlap on waiting, not more CPU, and a boot that adopted fifty runs at once would trade one pathology for another. A junk/zero/negative override falls back to the default rather than to 1 — silently restoring serial behaviour on a typo is the one outcome this must not have.

  The pool never stops early: one resume's failure costs exactly that resume, and the first error is rethrown only after every run has had its turn. Abandoning the queue on one bad item would recreate the head-of-line failure in a different shape.

### Patch Changes

- 323df0f: Adaptive per-connection fetch concurrency gate. The engine can fire more simultaneous vendor fetches than the account's concurrency grant allows (lanes × prefetch), and vendors that govern by concurrent requests answer the overflow with long backoffs served inside the fetch — invisible to every resource metric because a backoff is idle. The gate caps simultaneous in-flight fetches per company integration with a FIFO queue, and its cap is adaptive: it halves when a throttle is reported (including throttles a connector absorbed in its own retry and surfaced via ctx.RateLimitReport) and creeps back up by one on clean outcomes, clamped at the ceiling — so it converges on the account's real grant with zero configuration. **Opt-in:** the gate only exists when a ceiling is declared — a per-connection `Configuration.fetchConcurrency` override or the connector's `MaxConcurrencyHint`. Connectors that declare neither are completely ungated, byte-for-byte the previous behavior.
- 405c035: `syncConcurrency` now applies to writes, not just fetches.

  Opting into concurrency already made the apply path give up batch atomicity — on that path each
  record auto-commits on its own pooled connection specifically so concurrent streams cannot collide
  on a held transaction — and then applied the records one at a time anyway. The caller paid the price
  of concurrency and received none of it.

  The transaction-free path now runs a bounded pool of workers pulling from a shared cursor, capped by
  the requested `syncConcurrency` (clamped to 16). A fixed pool rather than `Promise.all` over the
  batch, because 500 simultaneous saves would swamp the connection pool.

  Both error behaviours are preserved: a poison record is still dead-lettered while its siblings
  commit, and a `SchemaNotGeneratedError` still fail-stops the whole map — now by stopping the workers
  at their next pull rather than grinding through the remaining records against a table that does not
  exist. `ApplyRecords` takes the concurrency as a defaulted trailing parameter, so the serial path and
  any caller that does not pass it are unchanged.

- b9a8324: An operator can bound how much a batched apply holds in memory.

  A batched write group holds every enrolled record's rendered SQL and parameters until `Submit`, so
  peak memory for an apply is roughly (maps in flight × group size × row size). With wide rows that is
  the largest allocation a sync makes, and a box that has run out of heap has no way to trade a little
  throughput for headroom.

  `MJ_INTEGRATION_BATCH_FLUSH_AT` sets a ceiling on deferred writes per group: on reaching it the
  group is submitted and replaced mid-batch.

  Unset — the default — means no mid-batch flush at all, so a batch remains exactly one group and one
  transaction. That default is deliberate: splitting a batch into several transactions is a real
  trade, since an earlier flush stays committed if a later one fails. The per-record fallback that
  follows a failed batch is idempotent, so the split is recoverable, but it is no longer
  all-or-nothing — which is why it happens only when explicitly asked for.

- ff1b875: Discovery: bound the keyless-parent sample to the classifier's significance floor.

  When a REST template-var child is sampled, its parent chain is walked lazily — the leaf's record target is the only bound, and it propagates all the way up. The one exception is a parent that declares no primary key: it cannot be descended into until its key is classified from its own rows, so some rows must be read up front.

  That read was sized to the leaf's target (default 500). The value-statistic classifier's significance floor is 50 rows, and above it more rows buy no additional verdict — so up to 10x the needed parents were fetched before a single child record was yielded. Because a parent may itself be a template-var child, each of those rows is a fetch that recurses up every level above it, multiplying the over-pull by the chain's depth.

  The buffer is now `min(target, 50)`. The resolved key is a local addressing decision used only to build child URLs — it is never persisted as the parent's primary key, which comes from that parent's own first-class discovery pass — so the extra rows were being spent on a throwaway verdict. Sampling accuracy is unchanged (50 is the floor the classifier itself applies, and the same floor every top-level object's key decision uses), and the declared-key path is untouched.

- 6242df1: A transport failure is retryable again: read the error's `cause` chain, not just its message.

  `fetch` (undici) reports EVERY transport failure as the bare message `fetch failed` and puts the
  real reason — `ECONNRESET`, `ENOTFOUND`, `EAI_AGAIN`, `UND_ERR_SOCKET`, `socket hang up` — in
  `error.cause`. `ClassifyError` only read the top-level message, so that string matched no
  pattern, fell through to `UNKNOWN_ERROR`/`Critical`, and was therefore **not retryable**: a
  routine network blip ended the object's fetch loop, and the sync stopped early while reporting
  success on a partial pull. Measured on a long-running production sync, this fired every 30-60
  minutes and was indistinguishable from a completed run.

  `ClassifyError` now flattens the error's message plus every `cause` in the chain (depth-capped,
  so a cyclic chain cannot hang it) along with any `code`/`errno` found along the way, and checks
  an explicit list of transport-level signals FIRST — because a request that never reached a server
  carries no verdict, and must not be shadowed by a deterministic-looking keyword appearing deeper
  in the chain. Those classify as `NETWORK_TIMEOUT`/`Warning`, which the existing retry path
  already honors.

  Deliberately an explicit signal list rather than a loose substring: the neighbouring
  `DATABASE_ERROR` branch previously had to be narrowed for exactly that reason, and
  deterministic errors (duplicate key, FK violation, write-verification) must keep classifying as
  before.

- 2003cd3: Make the `FetchChanges` per-page timeout configurable instead of a hard-coded 30s.

  `IntegrationEngine` previously wrapped every `FetchChanges` call in `DEFAULT_OPERATION_TIMEOUTS.FetchChangesMs` (30s) with no way to change it. That punished the connectors that need it most: a connector that fans out one request per parent record does `BatchSize` requests inside a single `FetchChanges` call, so its page time scales with batch size and with however much concurrency the adaptive controller currently allows. Once a page exceeded 30s the timeout fired and `WithRetry` re-ran the _same_ page, paying the full cost again, until the retry budget was spent and the object ended with an incomplete result set.

  Two new resolution sources, checked before the framework default:
  - `CompanyIntegration.Configuration` → `{"fetchTimeoutMs": 120000}` — per-deployment, no code change. Settable and readable as a typed `FetchTimeoutMs` field on the `IntegrationSetSyncConfig` / `IntegrationGetSyncConfig` GraphQL surface, alongside the concurrency, rate-limit and discovery-budget knobs it sits with in that JSON.
  - `BaseIntegrationConnector.FetchChangesTimeoutMs` — a connector declares its own default (`null` keeps the framework's 30s).

  Precedence, highest first: `Configuration.fetchTimeoutMs` → `connector.FetchChangesTimeoutMs` → `DEFAULT_OPERATION_TIMEOUTS.FetchChangesMs`. **Both** override sources go through the same guard: non-numeric, non-finite and non-positive values are rejected and fall through to the next source. That matters for the connector source in particular — its declared type is `number | null`, so `0`, a negative, or the `NaN` you get from `Number(process.env.UNSET)` are all type-legal, and `setTimeout` coerces every one of them to ~1ms rather than erroring, which would silently time out every page. Resolution happens once per entity map.

  Fully backward compatible — with neither source set, behavior is byte-identical to before. `FetchChangesTimeoutMs` is additive to the `BaseIntegrationConnector` public surface, and `patch` is still the right level: every MJ package shares one `fixed` group, so `minor` is reserved for branches that change the database (a migration, or `metadata/**` that becomes one at release). This branch changes neither.

  Separately, an **unskippable fetch failure no longer completes silently.** When a persistent error hits a page the engine cannot page past (cursor paging, or the page-skip budget spent), the object stops with an incomplete result set — and previously reported nothing, so an object whose very first page failed was indistinguishable from a clean "nothing changed" run. It now emits a structured `FETCH_ABORTED_INCOMPLETE` warning on the run-event stream **and** records a `Warning`-severity entry in `CompanyIntegrationRun.ErrorLog`, so the condition survives in queryable run history rather than only in a pod-local artifact. The run's `Status` is deliberately unchanged (`Success` unless a record actually errored): the watermark is held, so the unfetched window is retried next run — this is a warning, not a failed run.

- bb79505: Tell a connector when it is being sampled, so a discovery sample cannot silently become an exhaustive walk.

  Discovery needs a corpus, not a corpus of everything: ~50 records is enough to infer columns, types, string widths and a provable primary key. `DiscoverFieldsViaFetch` already knows that and already computes a budget — but it hands that budget to the code CONSUMING the record stream, and the consumer only regains control BETWEEN `FetchChanges` calls. Nothing was ever passed to the connector, and `FetchContext` had no field for it, so a connector could not honour a budget even if it wanted to. It had no way to know it was being sampled rather than synced.

  That is survivable while one `FetchChanges` is one HTTP page — the consumer stops after 50 records and the gap never shows. It is not survivable for a parent-scoped object, where a single call fans out internally into one request per parent: control does not come back until every parent has been walked, so there is nothing for the consumer to interrupt. Observed live 2026-08-12: a Totara discovery spent 28 minutes inside one `FetchChanges`, walked every parent, and returned `rows=0` — half an hour of correct, pointless work to collect a sample it could never have found there.

  `FetchContext` gains three optional fields, set by `DiscoverySampleRecordStream`:
  - `IsDiscoverySample` — this call exists to characterise the shape of the data, not to move it.
  - `SampleTargetRecords` — stop once this many records have been collected.
  - `DeadlineMs` — epoch ms after which the connector should stop and return what it has.

  `SampleTargetRecords` is deliberately the primary stop and `DeadlineMs` only the backstop. A child object yields records only through its parents, so capping the number of parents visited would be wrong — if the first three courses have no enrolments you genuinely must keep walking to find fifty rows. Counting records stops the walk the moment it has enough, at whatever parent that happens to be; the deadline exists for the other case, parents that will never yield anything, where no record count is ever reached and only the clock can end it.

  No behaviour change on its own: every field is optional and a connector that ignores them behaves exactly as before. `DiscoverySampleRecordStream` gains an optional trailing `deadlineMs` parameter, so existing overrides keep compiling unchanged.

- d40251e: Discovery samples are now bounded and observable:
  - **The base sampler enforces its own deadline between pages.** The deadline was handed to the connector so it could bound its internal fan-out, but a connector that ignores the marker (every connector predating it) keeps returning `HasMore=true` — and nothing above it enforced the budget at all, so an object one page short of its sample target was asked again forever. The sampler now stops at the deadline between pages, keeping everything collected so far. Legacy callers with no deadline are unchanged.
  - **A discovery watchdog names what is in flight.** From outside the process, a hung sample and a busy one were identical — nothing logged between start and end. While samples run, a ticker (default 15s, `MJ_INTEGRATION_DISCOVERY_WATCHDOG_MS`, `0` disables) names every object still in flight with its age, stage, pages, records, and time to deadline; silence now means the process is gone. The timer is unref'd and exists only while samples are in flight.
  - **Entry/exit lines with a budget marker.** `DiscoverFieldsViaFetch` logs what it set out to do and what it cost, and flags an object that consumed ≥90% of its time budget — separating "slow source" from "this object can never satisfy its stop condition".

- 653c51d: A discovery sample that degrades to the catalog description now says so.

  When streaming fails, `DiscoverFieldsViaFetch` falls back to single-sample `DiscoverFields` — the
  catalog's own description, which carries no observed widths. The fallback was announced only to the
  console, so from the pipeline's side it was indistinguishable from a successful sample: the method
  returned fields and the run recorded a discovery that succeeded. The object then kept whatever width
  its catalog guessed, and every longer value it later received was dropped at sync time as a string
  overflow.

  `DiscoverFieldsViaFetch` takes an optional `OnFallback` notifier, and the creation pipeline passes
  one that emits a `discover-fields-fallback` stage error naming the object and what is unknown for
  that run. Behaviour is otherwise unchanged — the fallback still happens, callers that pass no
  notifier are byte-identical, and a throwing notifier cannot turn a degraded discovery into a failed
  one.

- 52490a7: Discovery now honours the `discoveryMaxRecords` setting it already exposed.

  `DiscoverFieldsViaFetch` resolves three budgets from per-connection Configuration, falling back to env then a default. Two of them read Configuration. `maxRecords` did not — the read was simply absent from the line:

  ```ts
  timeBudgetMs = opts ?? cfgInt(cfg.discoveryTimeBudgetMs) ?? env ?? default   // wired
  batchSize    = opts ?? cfgInt(cfg.discoveryBatchSize)    ?? env ?? default   // wired
  maxRecords   = opts ??              (nothing)            ?? env ?? default   // not wired
  ```

  Everything around it worked: `discoveryMaxRecords` is declared in the config type, documented in the comment directly above as a per-connection knob, accepted and persisted by `IntegrationSetSyncConfig`, returned by `IntegrationGetSyncConfig`, and surfaced in the product as a "Max records" settings field. The value saved and was read back correctly — nothing ever used it.

  The effect was that the one discovery budget an operator actually wants to lower for a slow source was the only one that could not be changed without an app setting and a process restart, while its two siblings were settable from the UI.

  Precedence now matches the other two: explicit opts > per-connection Configuration > operator env > default. No default changed.

- 716b930: Discovery samples the union of declared and runtime objects, and honours a scoped introspection.

  Sampling was reachable only through a `DiscoverObjects` hit: the loop that sampled iterated the
  runtime list, so a declared object the connector does not re-surface at runtime — the normal shape
  for a catalog-driven connector, and for every object when `DiscoverObjects` fails — was never
  sampled. It kept whatever width the catalog guessed, which is how a column declared at 255 drops
  every longer record at sync time, and it could only gain undeclared columns later, one sync at a
  time, through the overflow path.

  `StageIntrospect` now iterates declared ∪ runtime, sampling each object exactly once through a
  single extracted `SampleDeclaredObjectInPlace`. A `DiscoverObjects` failure is no longer total —
  the declared catalog is already in hand, so those objects are still sampled — and the failure is
  recorded on the Introspect checkpoint as `discoverObjectsFailed` so a consumer can tell "the source
  has no other objects" from "we never got to ask". A scoped introspection's `ObjectNames` filter now
  also applies to the runtime pass, which previously pulled and sampled the whole catalog anyway.

  Merge direction is unchanged: sampling fills gaps and widens, never overrides, and a sampling
  failure leaves the declaration exactly as it was.

- fa616d3: Discovery samples the source for every declared object, and merges what it sees without overriding what was declared.

  Streaming records at introspect time used to happen only for an object that arrived with no fields. That is a gate on the wrong question: sampling answers three, and a declaration can only pre-answer one of them.

  | question                                    | can a declaration answer it?                   |
  | ------------------------------------------- | ---------------------------------------------- |
  | what is the primary key?                    | **yes** — a declared key is authoritative      |
  | which fields does the source actually send? | no — a catalog lists what the vendor documents |
  | how wide are the values?                    | no — only the data knows                       |

  So an object declared with fields and a key was never sampled. Its undeclared columns arrived later through the custom-overflow path, one sync at a time, and its widths were whatever the catalog guessed — a column declared 100 wide against 900-wide data is not slow discovery, it is a truncation or a migration written by hand afterwards.

  Sampling is now unconditional, and the merge is deliberately one-directional — it fills gaps and widens, never overrides:
  - **Primary key** — a declared key wins outright, even when the sample nominates a different column. Overriding it is how a child table ends up keyed on its parent's foreign key. An observed key is adopted only when none was declared.
  - **New fields** — an observed field absent from the declaration is added, so its column exists at RSU time instead of appearing in overflow after a sync.
  - **Widths** — effective length is `max(declared, observed)`, and an unbounded declaration beats any measured number. Never shrink: shrinking is the one outcome that loses data.
  - **Everything else** — labels, descriptions, types, nullability, relationships — the declaration stands. A sampled type is inferred from a handful of values; a declared one was written down.

  A fetch failure leaves the declaration exactly as it was, so the worst case is the behaviour that shipped before, and the error now says which of the two losses occurred — an object with no fields at all cannot sync until sampling succeeds, whereas one with a declaration merely runs with unknown widths for that run.

  This supersedes the narrower fix that widened the gate to "no fields, or no key": the gate is gone, and the key rule it introduced is preserved as the primary-key rule above.

- 29187f8: An explicit MAX width (`-1`) survives discovery instead of being silently narrowed.

  `-1` is the unbounded convention both dialects already speak — `sqlServerDialect` renders `len === -1` as `NVARCHAR(MAX)` and `postgresqlDialect` as `TEXT`. So it is the WIDEST width available, but two places ranked it as the narrowest:
  - `decideLengthOverlay` compared numerically, so `decideLengthOverlay(-1, 4000)` returned `4000` — any sampled width beat MAX. An operator who widened a column to unbounded because real values exceed every bounded width had it narrowed again on the next discovery.
  - `TypeMapper` routed `-1` through the `string` modality, where `resolveStringType`'s `maxLength > 0` test is false and the fallback is `NVARCHAR(255)` — the narrowest possible column for a field explicitly asked to be the widest.

  The consequence is worse than truncation: records too long for the re-narrowed column are **skipped whole**, so the data simply stops arriving with no error on the row.

  `decideLengthOverlay` now treats `-1` as the widest on both sides — a persisted MAX is never narrowed, and a source that reports unbounded upgrades a finite persisted width, consistent with the existing grow-only rule. `TypeMapper` resolves an unbounded width through the `text` modality, which each dialect already maps to its own unbounded type. A primary key is clamped to the dialect's key ceiling instead, since MAX is not indexable — a special case rather than a comparison, because `Math.min` would return `-1` here.

- f2fa6b3: Honour `Retry-After` between fetch attempts, and re-acquire a rate token on each retry.

  A 429 was already retried — `WithRetry` wraps `FetchChanges` and `IsRetryableError` admits `RATE_LIMIT_EXCEEDED` — but two things around that retry made the adaptation ineffective:
  - **The wait ignored what the source said.** `computeDelay` is pure exponential backoff plus jitter. The `Retry-After` a connector can already parse was consumed only by `RateLimiter.ReportThrottle`, which is called from the `catch` — after every attempt is exhausted. A source replying "expected available in 60 seconds" was retried on a ~1s/2s ladder regardless.
  - **Retries bypassed the limiter.** The rate token is acquired once, _before_ `WithRetry`, and never between attempts. So even once the bucket was frozen by a throttle report, the retries sailed straight past it.

  Net effect: a throttled object burned its attempts in a few seconds and ended with zero records, while every other object fetching concurrently kept hammering the source, because the shared bucket was never frozen in time to matter.

  `WithRetry` now takes two optional hooks, both no-ops for existing callers. `DelayForError` may replace the computed backoff with a source-directed wait — returning null or undefined keeps today's backoff, so a connector that cannot parse `Retry-After` is unaffected. `BeforeRetry` is awaited after the wait and before the next attempt, which is where the fetch path re-acquires its rate token, so a retry passes through the same gate the first attempt did and actually waits out the freeze.

- 5b30129: Stop one hung discovery from making a connector permanently unrefreshable.

  `Run()` coalesces concurrent callers for the same CompanyIntegration onto a single promise, and removes the map entry in a `finally` — which only fires when that promise SETTLES. A run that hangs therefore owned its slot forever, and every later refresh took the `if (inFlight) return inFlight` path and attached to a promise that would never resolve. No new run started, no `run.start` was emitted, nothing reached the workspace log: from the outside the request simply vanished.

  That is the whole explanation for behaviour that read as random for two days. A fresh process discovers in ~4 minutes; one hang poisons the slot; every attempt after it hangs; restarting the workspace clears the in-memory map and it appears fixed — until the next hang. Observed live 2026-08-12: a run frozen at `EventCount 5` with healthy runs on either side of it, and a customer pressing Re-check to no effect and no log output.

  Coalescing is correct for concurrent callers, but it is only safe if runs terminate, and nothing guarantees that. The entry now carries its start time and expires after `IN_FLIGHT_MAX_AGE_MS` (20 minutes): past that a caller stops trusting it and runs fresh, logging the discard. This does not stop the stalled work — a promise is not cancellable — it stops one hang from costing every future attempt.

  The `finally` now clears the slot only if it still holds _this_ run's promise, so a run settling after it was evicted cannot drop a newer run's entry.

- e7b4833: Index integration-object fields, and memoise the per-record field view.

  `GetIntegrationObjectFields(objectID)` was `this._integrationObjectFields.filter(f => UUIDsEqual(f.IntegrationObjectID, objectID))` — a full scan of every `IntegrationObjectField` in the process, on a path that runs **per record**: a connector's `RawToExternalRecord`/`TransformRecord` resolves an object's fields for every record it transforms. On a catalog of 364 objects, that scan plus the generated `IntegrationObjectID` getter it invokes per element measured **~46% of process CPU** in a live profile.

  It is now backed by a lazily-built `objectID → fields` index, keyed on the **identity** of `_integrationObjectFields`. The engine replaces that array wholesale on load/refresh (and `SeedForTesting` replaces it directly), so a new array is a new index automatically — there is no invalidation hook to forget. Keys are normalised the same way `UUIDsEqual` compares, so SQL Server's uppercase and PostgreSQL's lowercase land on the same bucket, and the `objectID == null` case keeps the original both-null-matches semantics via the unindexed path rather than inventing a magic key. Callers still receive a fresh array per call, so sorting or splicing the result behaves exactly as before.

  Also adds `RefreshCatalog()`, which re-reads **only** the `IntegrationObject`/`IntegrationObjectField` datasets straight from the database. `RefreshItem` will not do: it reloads through the local dataset cache, which is the very thing that goes stale when the catalog is edited by direct SQL, a sproc-based sync push, or another process — `BaseEngine`'s auto-refresh only observes in-process `BaseEntity` saves. Replacing the arrays is also what invalidates the memoised views, since both the field index and the connectors' `GetCachedFields` memo key on array identity.

- 9cce262: Refuse to write a record that has no value for its soft primary key.

  `CreateRecord` treated a missing mapped key as proof of a new row. That holds for a destination whose key is _generated_ — identity column, server-assigned UUID — because those rows are matched by record map rather than by key value. It does not hold for a **soft** primary key, which is the external system's own identifier stored as ordinary data: `DDLGenerator` deliberately emits it with no `PRIMARY KEY` and no `UNIQUE` constraint, since a unique constraint would reject legitimate rows. Nothing at the database level rejects a NULL key.

  A row written without its key can never be matched again. The next sync's existence check misses it and inserts another copy, and the pass after that inserts another. Every business column is populated and only the key column is empty, so nothing looks wrong from the outside — the failure is silent and compounding.

  The engine now refuses such a record before the insert/update decision, scoped to `IsSoftPrimaryKey` so generated-key destinations are entirely unaffected. The refusal is reported as `KEYLESS_RECORD_REFUSED` on the run's event stream (and to the console even without a logger — silence is the failure mode being fixed), names the entity and the key columns, and points at the two places the cause actually lives: the field map, and whether discovery resolved the object's primary key. It returns `'skipped'` rather than throwing, so one misconfigured object is counted instead of taking down the run.

  Any connector that returns an empty key reproduces this — a discovery that never resolved a PK, a field map missing the key column, a source that stops returning its id field — so the guard is the invariant that makes the whole class impossible to write.

  The refusal names the key columns that were actually absent rather than every soft column on the entity: `mappedPK == null` means some part of a composite key was empty, not all of it, and naming a populated column sends the operator to a field map that is working.

- 79afbff: Discovery can now sample a multi-var child — and everything beneath it — when the tuple is provable.

  A child whose APIPath carries two or more template vars was deferred outright, and the deferral
  CASCADED: not just `/a/{aId}/b/{bId}/d` itself but every descendant of it got no sampling at all —
  no custom columns, no observed widths, and an object with no declared primary key was dropped
  entirely, since sampling was its only route to one.

  Real multi-var paths are overwhelmingly NESTED (`/campaigns/{cid}/funds/{fid}/gifts`, where funds is
  itself a child of campaigns), and a streamed record of that innermost parent already carries the
  whole tuple — its own id natively, its ancestor's tagged on by the recursion one level down. The new
  sampler resolves every var, streams the innermost candidate parent, and substitutes ALL vars from
  each record's own fields. A record that cannot fill every var is skipped; a candidate that proves
  barren over a bounded probe is abandoned for the next; when no candidate covers, the child adjourns
  to declared-only fields exactly as before.

  The old deferral's constraint still holds absolutely: no partial substitution ever leaves the
  process, and genuinely independent parents (neither knows the other's key) still adjourn — valid
  pairs are unknowable from data, and guessing them is the malformed-request bug the deferral existed
  to prevent. The difference is that a subtree now only dies when its tuple is genuinely unknowable,
  not whenever an ancestor merely had two parents.

- d29d6b9: Stop retrying the engine's own `FetchChanges` timeout — it multiplied load on sources that were already too slow.

  `WithTimeout` is a `Promise.race` with no cancellation: when the budget expires it rejects, but the wrapped operation **keeps running**. `ClassifyError` maps the timeout to `NETWORK_TIMEOUT` and `IsRetryableError` treats that as transient, so the fetch path retried it — up to `MaxAttempts: 3`.

  For a connector that fans out one request per parent record inside a single `FetchChanges` call, that meant attempt 1 timed out with its requests still in flight, ~1s later attempt 2 issued a _second_ full page of vendor requests overlapping the first, and ~2s later a third overlapped both. Up to **3× the concurrent load on a source that could not finish the work once** — a reliable way to earn a genuine 429, which _does_ back the adaptive limiter off. And the retry could never have succeeded on its merits: the same work under the same budget exceeds it again.

  `WithTimeout` now rejects with a new exported `OperationTimeoutError` (same message text, so `ClassifyError`, logging and the run-event stream are unchanged), and the fetch retry predicate excludes it by `instanceof`. The exclusion is deliberately identity-based rather than dropping `NETWORK_TIMEOUT` from `IsRetryableError`: `ClassifyError` folds `econnreset` in under that same code, and a reset socket genuinely is worth retrying. A vendor's own "gateway timeout" also stays retryable — only a budget _this engine_ set is treated as terminal.

  A page that exceeds its budget now fails once and lets the object end incomplete, which surfaces as the `FETCH_ABORTED_INCOMPLETE` run-event warning rather than after three full-cost attempts. Deployments that need a longer budget raise `Configuration.fetchTimeoutMs` or the connector's `FetchChangesTimeoutMs`, which is what those knobs are for.

  Also corrects a comment on `BaseIntegrationConnector.FetchChangesTimeoutMs` that described a timeout→concurrency-cut spiral. Only `RATE_LIMIT_EXCEEDED` feeds the adaptive limiter; a timeout never cut concurrency directly.

- e3a1425: An object the account cannot serve no longer fails loudly on every sync.

  A vendor catalog lists record types a given account has not enabled. Asking for one returns the same
  error every run, forever, and treated as a fetch failure it costs an error event and a retry ladder
  per object per run — 71 such objects on one live connection produced 71 hard failures every sync,
  burying the real ones.

  The engine now recognises the signal as its own kind: `ObjectUnavailableError`, or any error carrying
  `code === 'OBJECT_UNAVAILABLE'` so a connector can classify one without a peer version bump. The map
  ends cleanly with a single warning — no retry ladder, no `FETCH_INCOMPLETE`, watermark untouched.

  The verdict is deliberately NOT persisted between runs. Remembering it would save one probe per
  object per run, and the object count in any real system is small enough that the trade is bad: a
  stored verdict is wrong from the moment the account changes, and every scheme for noticing that — a
  recheck clock, a full-sync override, a manual-run override — is another thing to keep correct.
  Re-asking every run is self-healing by construction, with nothing to configure and no staleness.

  It is also deliberately not modelled by disabling the entity map. `SyncEnabled`/`Status` are the
  user's levers; writing to them would conflate "this account cannot serve the object" with "the user
  does not want it".

- 427fa8b: Type and nullability overlays now respect a silent source, like every other attribute already does.

  The per-attribute rule in this file is that discovered metadata wins where the source states
  something and the declaration fills the silence. Descriptions, booleans and lengths all follow it.
  `Type` and `AllowsNull` did not:
  - `MapSourceType` answers every input, including `''` and `undefined`, because its fallback has to
    produce something for a genuinely unknown column. The caller used that answer either way, so a
    describe with no type opinion rewrote a curated `datetimeoffset` or `bit` to `nvarchar` — and a
    declared `nvarchar(MAX)` to a bounded `nvarchar`, which drops records at sync time.
  - `AllowsNull ?? !IsRequired` computed `true` when the source stated neither, because `!undefined` is
    `true` — so a describe with no opinion silently turned a declared NOT NULL column optional.

  Types are hard constraints backed by real DDL, so a wrong one is a migration rather than a cosmetic
  drift. `decideTypeOverlay` and `decideNullabilityOverlay` now make both decisions explicitly, in the
  same shape as `decideBooleanOverlay`. A source that states something still wins; `IsRequired` still
  derives nullability, since that is a statement made indirectly; and a field with no declaration still
  takes the mapped value, fallback included, because there is nothing curated to protect.

- 8e469c3: Writes for different entity maps no longer queue behind each other.

  Every engine write went through one provider-wide chain. That was necessary but too broad: the
  provider holds a single transaction on a single connection, so a write issued while that transaction
  is open joins it — and the chain was the only thing preventing one batch's transaction from
  swallowing an unrelated map's watermark save. The cost was that maps syncing concurrently also
  serialized all their bookkeeping, including when no transaction existed at all.

  `WriteSerializer` replaces the chain with a two-mode lock. Work that opens the provider transaction
  runs exclusively, exactly as before. Work scoped to one entity map that opens no transaction —
  watermark bookkeeping, match resolution, and the post-batch flushes of a batched apply — runs keyed
  by entity map: different maps overlap, the same map stays ordered.

  Waits are acyclic by construction: an exclusive section snapshots the in-flight keyed work at call
  time, and a keyed call captures the barrier at call time, so nothing ever waits on work created
  after it. Chains continue past rejections, so one errored batch cannot wedge later writers.

- d10f112: Column deactivation now requires a source that DECLARED its field list complete.

  A source describes its objects in one of three shapes, and only it knows which: it names no columns
  at all, it returns only the account's CUSTOM columns, or it returns the full mapping. Only the third
  can prove a column is gone.

  That distinction was inferred from "the discovered field list came back non-empty", which cannot
  tell the second shape from the third. A source returning only custom columns therefore looked
  complete, and every standard column it did not restate became a deactivation candidate on a
  comprehensive refresh.

  `SourceObjectInfo` gains `FieldsAreAuthoritative`, and `decideAbsentDeactivations` deactivates
  columns only for objects that declared it `true`. An object that declares nothing is left alone —
  absence of evidence is not evidence of absence, the same rule the primary-key search already
  follows. Object-level deactivation is unchanged.

  The same rule now governs OBJECT deactivation, which was passing a hardcoded `IsAuthoritative: true`
  and so overrode every connector that declares its discovery partial — a refresh that did not return
  an object disabled it even for a source that cannot prove absence. It now reads the connector's own
  claim, like the field level does.

- f52be10: Fix a duplicate-record defect in the create-path prefetch elision.

  `extractMappedPrimaryKey` returns the primary key value(s) already `'|'`-joined — the same shape
  `PrefetchContentHashes` keys its `Present` set with. Two call sites instead treated that string as a
  field map and re-derived a key from it (`mappedPK[f.Name]`), which evaluates to `''` for every
  record. `provablyAbsent` was therefore unconditionally true whenever the prefetch covered the batch,
  `existed` was permanently false, and any existing row reaching the create path was blind-INSERTed
  instead of loaded and updated — a silent duplicate row on soft-primary-key tables, a duplicate-key
  error on hard ones. It also made both content-hash skips on that path unreachable, since they sit
  behind `existed`.

  Reachable whenever an existing row reaches `CreateRecord`: a cleared record map, a new
  CompanyIntegration over pre-existing rows, a `Create` verdict from matching, or `UpdateRecord`'s
  unmatched fallback.

  Both sites now use `mappedPK` directly. The decision moves into `isProvablyAbsent` so it can be
  tested against the real extractor's output rather than a re-implementation of it, and `CreateRecord`
  now records a key it creates into `Present` — a mid-batch flush commits part of a batch, and the
  per-record fallback re-applies that batch against the same precheck, where an already-inserted row
  would otherwise still "prove" absent.

  The regression was invisible to its own tests: they stubbed `extractMappedPrimaryKey` with an
  object-returning fake while the real method returns a string, and asserted the buggy expression's
  source text rather than its behaviour. The suite now drives the real extractor, the real prefetch and
  the real decision end to end, including the duplicate scenario and composite keys.

- 4f7f929: Pipelined page prefetch for cursor-paged connectors. The fetch loop was strictly serial — fetch page, process page, fetch next — even though the next cursor is known the moment a page arrives. The next page now starts downloading while the current one is mapped and written, hiding the shorter leg under the longer (~20-30% cycle reduction measured at a ~6s fetch / ~1-2s process split). Cursor mode only; offset/page modes interact with gap-skip resume and stay serial. The prefetch runs through the same governed envelope as a loop-top fetch (rate limiter, adaptive fetch gate, timeout, transient-only retry, once-per-episode throttle reporting), it is built from the fully advanced position (NextPage/NextOffset/NextCursor/NextAfterKeyValue — a stale AfterKeyValue would make a keyset connector re-run the previous seek and stop at exactly two server pages), and a drifted cursor discards it rather than consuming the wrong page. Kill switch: MJ_INTEGRATION_PREFETCH=off.
- 87aa62a: A batch that already proved a row absent no longer re-checks it per record.

  Each apply batch queries the destination for the rows it is about to touch. `CreateRecord` then
  asked again, one record at a time, with an `InnerLoad` — a `SELECT *` returning every column
  including any `NVARCHAR(MAX)` — usually to discover the row is not there. On a first full sync that
  is one wasted round trip per record.

  The prefetch now also asks about create-path keys (the key the mapped fields carry, which is exactly
  what `CreateRecord` was about to probe) and returns three separate facts: the stored content hashes,
  the set of keys proven to EXIST, and whether the query covered every record in the batch. Presence is
  tracked separately from hashes on purpose — a row can exist while carrying no hash, and conflating
  the two would turn an update into a duplicate insert.

  `CreateRecord` skips its existence load only when absence is proven: the batch covered every record
  AND this key was missing from the result. A partial prefetch, a failed query, or a
  destination-generated key all mean "unknown", and fall through to the load exactly as before.

- 595c945: The absence-proof prefetch now passes `IgnoreMaxRows`, so a row-limit default can never truncate it.

  A plain `RunView` is not unbounded — it falls back to the entity's `UserViewMaxRows`, which defaults
  to 1000. The prefetch's result is what `CoversWholeBatch` absence proofs are judged against, and
  coverage is computed from the request side, never reconciled with the response length: a silently
  truncated response would mark every existing row beyond the cap "provably absent" and re-INSERT each
  as a duplicate on every sync. Today the apply batch (500) happens to sit under the default cap, so
  nothing fires — a 2× margin defended by nothing. This engine already documents the identical trap on
  its push side and fixes it the same way.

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

- 0aa2b91: Reactivating a connection no longer blocks on a live schema introspect, and stops reporting a failed refresh as a clean zero-count one.

  `IntegrationReactivateConnection` was the last schema-refresh path still awaiting the pipeline inline. Its two sibling mutations already gained `awaitSchemaRefresh` plus a detached launch; reactivate never did, and kept a hand-rolled copy of the message the shared builders exist to fix.
  - **Reactivation no longer scans the source.** `runSchemaRefresh` now defaults to **false**: resuming a connection and rescanning its schema are separate decisions that this mutation used to fuse. A one-click resume would spend minutes of a vendor's rate budget on an introspect nobody asked for, and the catalog is usually exactly as current as it was when the connection was paused. `IntegrationRefreshConnectorSchema` remains the operation for "rescan now"; pass `runSchemaRefresh: true` to get both. **This changes what an existing caller gets by default** — a client that passes only `companyIntegrationID` will now reactivate without a refresh.
  - **When a refresh IS requested, it is detached by default.** Reactivation is durably committed before the refresh begins — the mutation returns as soon as the connection is actually active, naming the run to tail. Holding the response open for the minutes a live introspect takes cannot make the reactivation more true, and a load balancer that terminates a held request at a fixed ceiling turns a succeeded operation into a reported failure with no run ID to check. Create and Update keep blocking by default, because there the caller is sitting on a wizard form and the counts are the answer they asked for. `awaitSchemaRefresh: true` restores blocking here.
  - **Failed refreshes say so.** The inline path formatted its counts unconditionally, and a pipeline that fails returns rather than throws with every count at zero — so a refresh that died at the credential check reported "0 created, 0 updated, 0 PK-unresolved", indistinguishable from a source with nothing new. Reactivate now goes through the same `describeFinishedRefresh` the other two use, so a failure is named as one.

  Also surfaces apply-time warnings for declared integration rows an apply silently leaves out: an `IntegrationObject`/`IntegrationObjectField` that a rediscovery or a schema-limit breach set to `Disabled` is excluded from the source schema the apply materializes, so the table appears without the column — or a requested object is not created at all — and nothing in the output said why.

- 74e161d: One covering index for every record-map lookup, and a per-record write path that matches the batched one.

  Every access path to `CompanyIntegrationRecordMap` resolves a row by `(CompanyIntegrationID, EntityID, ExternalSystemRecordID)` — `RecordMapBatch.readExisting` on the hot path of every sync, `LoadAllRecordMaps` for the orphan sweep, and `SaveRecordMap`'s upsert lookup. The table carried only its two single-column auto-FK indexes, so each read picked one and key-looked-up the rest, once per record per sync on a table holding a row for every record ever synced. A composite with `INCLUDE (EntityRecordID)` serves all three with no key lookup.

  Separately, `SaveRecordMap` now applies the rule `RecordMapBatch.flushChunk` has always applied: when the row already maps this external ID to this MJ record, return without loading or saving. A row pointing at a _different_ MJ record is still loaded and rewritten, and a missing row is still created — only the genuine no-op is skipped.

  Scope note: the apply loop builds a `RecordMapBatch`, so the ordinary incremental path was already filtered and never paid the per-record cost. `SaveRecordMap` is reached from call sites outside the apply loop and as the batch's own per-record fallback when a set-based write fails — which is where it mattered most, since that fallback degraded into two round trips per record.

- af4bd79: Report a sub-minute connector-run deadline in seconds rather than rounding to
  minutes, and add the first test coverage for `RunDeadlineMs`.

  `RunDeadlineMs` is a public option and a caller may pass seconds, where rounding
  produced "the run deadline of 0min" — which reads as a pipeline bug rather than
  the limit the caller asked for. The 45min default is unaffected.

  The three new tests pin what a live run against a real database proved: a stage
  that never returns is failed _and_ writes `result.json` (the point of the
  deadline, since a run is reported in-flight precisely when that file is absent),
  the label renders in seconds, and `0` means "no deadline" rather than "already
  expired".

- f315e44: Give the connector-creation pipeline a whole-run deadline, so a hung stage fails instead of running forever.

  Every other budget in this system bounds something _inside_ a stage, and none of them can preempt an `await` that never settles. A connector's `outOfTime()` is only checked between requests; an HTTP abort signal governs only its own request; the discovery sample budget is spent by the code reading the stream. There is always one more layer able to stall — and when one does, the pipeline waits on it forever.

  Forever is literal. `complete()` and `fail()` are the only writers of `result.json`, and both sit inside the try/catch around the stages, so a stage that never returns reaches neither. Since `isInFlight` is computed as "result.json is absent", the run then reports itself running for the rest of time: no client can learn otherwise, no retry clears it, and the customer is left with a spinner over work that stopped being observable.

  Observed live 2026-08-12, three times on one connector — ConnectionTest completing in ~1s, Introspect starting, and the event stream flat for ten minutes and counting, against a reference run that finished the entire pipeline in 3m53s.

  Stages are now raced against `RunDeadlineMs` (default 45 minutes; 0 disables). This does **not** stop the stalled work — a promise is not cancellable, so it keeps running until the process ends — it stops _waiting_ on it. The run fails honestly, writes its artifact, and becomes retryable. A reported failure you can act on beats silence you cannot.

  The default is deliberately far above any healthy run, so it only ever fires on work that has genuinely stopped rather than work that is merely large.

- 64915b9: Discovery samples ~50 records per table by default, not 500.

  Sampling exists to answer three questions, and 50 rows fully answers two of them: a statistically
  significant primary key (50 IS the classifier's significance floor — more rows change no verdict) and
  which custom columns exist in the data. Only the third, the largest observed string, benefits from
  more rows, and it has its own safety nets: the width bucket pads to twice the observed maximum, the
  overlay only ever grows a width, and a value that overflows at sync time is recorded as a widening
  candidate rather than lost.

  Paying ten times the discovery time on every object of every connection to sharpen one answer in
  three is the wrong default. On a large catalog that difference is the difference between a discovery
  a person will wait for and one they won't.

  The default is now sourced from `PK_STAT_MIN_ROWS_FOR_SIGNIFICANCE` rather than restated, so the
  sample target and the floor it is chosen to match cannot drift apart. The precedence chain is
  unchanged — explicit options, then per-connection `discoveryMaxRecords`, then
  `MJ_INTEGRATION_DISCOVERY_MAX_RECORDS`, then this default — so a connection that wants deeper width
  fidelity raises it.

- de343b5: Stop error diagnostics from carrying credentials into the log.

  **GraphQL transport.** `graphql-request`'s `ClientError` serialises the originating request — variables included — into its own `message` at construction, and V8 then embeds that message in `stack`. A mutation carrying a secret therefore holds it in three places on the error at once, and `ExecuteGQL` logged the object directly before calling `LogError(e)`, which stringifies it and re-emits the same payload. Redacting `request.variables` on a copy reaches none of that; spreading the error to redact it also drops `message` and `stack`, since both are non-enumerable on `Error`.

  New `SanitizeGraphQLError` builds a fresh diagnostic object from an allowlist of safe fields instead — re-deriving the message from `response.errors[0]` and stripping the header line off `stack` — so a change to the upstream error shape cannot silently widen what is logged. Response status, GraphQL errors, error code, query text and stack frames are all preserved; only values are withheld, and the log gains the variables' _shape_ (key names and value types, never values) so a redacted failure stays diagnosable. The caught error is never mutated, so JWT-expiry handling and every caller of the rethrown error are unaffected.

  `GraphQLProviderConfigData.LogVariableValues` (default `false`) opts in to logging values during development, mirroring the server's existing `loggingSettings.graphql.logVariables` tier.

  **OAuth2 token endpoints.** A token endpoint is the one call where a credential arrives in a response _body_. Five sites echoed that body into an `Error` message: the Integration and Actions OAuth2 managers, the MCP client's `TokenManager` and `ClientRegistration`, and the SharePoint storage driver's token refresh. RFC 6749 §5.2 says an error response carries no token, which makes this look safe — but token endpoints routinely echo the failing request back, and that request carries `client_secret` and the refresh token. The Integration site was reached on HTTP 200 as well, whenever the token sat somewhere its parser did not look, in which case the echoed body _was_ the access token.

  New `describeTokenEndpointFailure` in `@memberjunction/global`, shared by all five, surfaces only `error` and `error_description` and withholds everything else, including bodies that fail to parse.

  No API removals and no behaviour change for callers: the only observable differences are the contents of log lines and the text of token-endpoint error messages.

- 5c1d762: A row whose content hash goes stale is repaired once, instead of losing its fast path forever.

  When a source stops sending a column, the mapper OMITS the absent key rather than mapping it to null
  — a missing value is not a null value. The recomputed content hash therefore differs from the stored
  one, so the hash fast path correctly does not skip. But `SetEntityFields` never touches that column
  either, so the entity is not dirty and the unchanged-record skip fires instead — and that path never
  refreshes the stored hash.

  The mismatch was permanent. That row lost the content-hash fast path for good, paying a full load and
  a field-by-field compare on every sync from then on, until some other field happened to change.

  A stale hash now counts as sync state needing repair, alongside a tombstone or an error status: one
  write brings the stored hash back in line with what is actually being mapped, and every later sync
  skips the row cheaply again. It deliberately does not conclude the column is gone — absence in the
  data is not evidence of absence in the schema, and the column's value is left exactly as it is.

- d31cba4: A connector can declare a source field excluded from sync.

  There was no way to say "do not sync this field". The nearest lever — deactivating its field map — does not exclude the value, it **reroutes** it: `FieldMappingEngine` captures every unmapped source key into `UnmappedFields`, the writer parks it in `__mj_integration_CustomOverflow`, and the custom-column promoter can later resurrect it as a real column. So the field costs more, not less.

  `SourceFieldInfo.SyncDirective?: 'Sync' | 'Exclude'` closes that. `undefined` means Sync, so connectors that predate this behave exactly as before.
  - **Persisted with no migration.** `IntegrationSchemaSync` writes the directive into `IntegrationObjectField.Configuration`, an existing JSON column. Overlay semantics match every other attribute — a stated directive wins, a silent connector preserves what is stored — so an operator-set directive survives connectors that never heard of the feature.
  - **Stripped before flatten and before mapping.** An excluded key reaches neither `MappedFields`, nor `UnmappedFields` (and so never the overflow column), nor the content hash, whose basis is `MappedFields`. An excluded field therefore stops influencing change detection entirely, rather than quietly forcing rewrites. The no-exclusions path allocates nothing.
  - **Visible in the run log.** The engine resolves the exclusion set once per entity map and emits `sync.entity-map.exclusions` naming what was withheld.

  Existing columns are untouched: exclusion stops fetching into them, and dropping a column stays an operator decision.

- 905820a: Sync-scoped write-side-effect suppression. Record Changes and geocoding are per-write side effects, but the only way to relieve a high-volume writer of them was turning the entity flags off — which also turns them off for every human and API writer of the same entities, permanently. New `EntitySaveOptions.SkipRecordChanges` / `SkipGeoCoding` (and `EntityDeleteOptions.SkipRecordChanges`) scope the suppression to the individual save: providers omit the audit-row wrap and the geocode side trip for saves that carry the options, and only those. The sync engine sets them on its own writes when the connection asks via `Configuration.writeSideEffects === 'suppressed'` — fail-closed: absent or malformed configuration keeps the side effects on, and a save outside a suppressing sync run can never carry them. Materially identical to flags-off for the sync's writes; invisible to every other writer. The delete option is mirrored onto the GraphQL `DeleteOptionsInput` because the schema-sync gate requires every `EntityDeleteOptions` field to appear there, but it is **not honoured over the wire**: every wire entry point sanitizes it back to false and logs the attempt, because suppressing an audit row is a higher privilege than `entity:delete` — the only authorization a delete mutation performs. That keeps delete at exact parity with save, whose options have no GraphQL input type at all.
- cc474d5: A sync batch can send its writes together instead of one at a time.

  The apply loop already made a batch atomic — `BeginTransaction`, apply each record, `Commit`. But atomicity is not batching: each record's `Save()` still sent its own statement, so N records cost N round trips, and on a high-latency link the round trip is the write ceiling.

  A `TransactionGroup` closes exactly that gap. Enrolling an entity in one makes `Save()` defer its **write** to `Submit()` while still doing everything else it does — validation, row-scope checks, `GenerateSaveSQL` producing the generated CRUD procedure call, Record Changes, and `OnAfterSaveExecute` when the result returns. The statements then travel together.

  This is the distinction that matters: the speed comes from _how the SQL travels_, not from skipping what the SQL does. Writing rows directly reaches similar numbers by not calling the procedures at all, and pays for it with every stored-procedure side effect, every Record Changes row, and every save event — including the cache-invalidation events that `TrustLocalCacheCompletely` is justified on.

  Opt-in per connection via `Configuration.writeMode === 'batched'`, and it fails closed: absent, unparseable, wrongly-typed or unrecognised configuration keeps the proven per-record path, so the default never changes underneath an existing tenant. A group that fails to commit routes into the same handler a thrown error does, so the existing degradation is reached by both shapes — counters restored from the batch snapshot, queued record maps discarded, and the batch re-applied record-by-record so one poison record cannot cost its healthy siblings.

  The group rides the run's `AsyncLocalStorage` context rather than a threaded parameter, for the reason that context already exists: the entity is constructed several frames below the code that owns the batch.

  Requires the batched submit in `@memberjunction/sqlserver-dataprovider` and `@memberjunction/postgresql-dataprovider` to be the thing that makes it one round trip; without those a group is atomic but still serial, which is today's behaviour.

  Batched writes no longer force concurrency 1.

  The write mutex existed because the shared provider connection holds one transaction at a time, and it wrapped the whole apply block. For `BeginTransaction` + per-record `Save()` that is right — the transaction is open across the batch. For a batched batch it is not: a `TransactionGroup` is an in-memory list until `Submit()`, so enrolling an entity validates, checks row scope, renders the CRUD procedure call and parks it without a statement travelling or a transaction opening. Only `Submit` touches the connection.

  So the whole apply block was being serialized on account of work that never needed it, and the cost was the thing batching exists for: maps could not overlap on fetching, paging, transforming or enrolling, because they were queued behind each other's writes.

  The batched path now takes the mutex only around the writes — the group's `Submit`, the reconciled-skip touch, and the record-map flush. One transaction is still in flight at a time, so the invariant is unchanged; what changes is that everything which never touched the connection now runs in parallel.

  Each batch keeps its OWN group, in its own `AsyncLocalStorage` scope. Assigning onto the shared run context would be a single slot, and the moment two maps overlap the second would overwrite the first's group and enrol its records into the wrong batch. Per-batch scoping also keeps failures isolated: a poison record fails the group its own map owns, and a map applying alongside it is untouched — no shared transaction means no way for one map to make another fail.

  Nesting the mutex is deliberately avoided rather than merely unused: the inner call waits on a chain that already contains the outer one, so it would hang instead of erroring. Under the outer mutex the writes are already serialized and run inline; the batched path takes it per write. That hazard is covered by a test, because a deadlock leaves nothing to read.

  Batching follows `writeMode`, not concurrency.

  Gating the decision on `useTransaction` — which is `getSyncConcurrency(config) <= 1` — would have meant batching only ever engaged at concurrency 1, the exact tradeoff this change exists to remove. Raising concurrency would silently drop every record back onto the per-record pool, and nothing in the sync reports that: throughput simply fails to improve, which is indistinguishable from the feature not helping.

  Batching is a property of how the writes travel; concurrency is a property of how many maps fetch at once. They are independent, so the decision follows `writeMode` alone and the batch-atomic branch is entered whenever writes are batched. A batched batch is atomic by construction — the group is one transaction — so entering that branch is what it already meant; at concurrency above 1 the atomicity is per entity map, and a group failure still degrades to the record-by-record retry.

  The per-record fallback no longer opens a provider transaction when writes are batched.

  With batching decoupled from concurrency, the degradation path became reachable with more than one entity map in flight — and it was the one piece of the batched path still reaching for the provider's transaction. That state is not per-caller: `_transactionDepth`, the active transaction and the savepoint counter are single fields on the one shared provider instance. A second concurrent caller therefore reads a depth of 2, treats itself as nested and issues `SAVE TRANSACTION` against a transaction the first caller may already have committed; the depth it leaks then fails every later query on that connection with "Transaction has not begun. Call begin() first." The corruption outlives the sync, because the provider is shared with everything else reading through it.

  The transaction was not buying anything to begin with. `ApplySingleRecord` performs exactly one write — a create, an update or a delete; record maps are queued into `RecordMapBatch` and flushed set-based afterwards — so there is no multi-statement unit for a transaction to make atomic. A single statement either commits or it does not, and the retry's next attempt starts clean whether or not a rollback was issued against a transaction that never held anything.

  So when writes are batched the fallback now applies each record on auto-commit. The write itself is unchanged — the same `ApplySingleRecord`, the same `Save()`, the same generated CRUD procedure, the same Record Changes — it simply stops opening a transaction around one statement. This is what the concurrent non-batched path has always done, through the same call, which is the evidence that the shape is sound rather than merely smaller.

  The sequential path keeps the per-record transaction exactly as before: there the engine owns the provider on its own, so the shared counter cannot be raced, and a deadlock or momentary timeout still rolls back and retries clean. The behaviour is selected by the caller rather than inferred, and the default is the sequential one, so a path that has not been considered keeps today's semantics.

  Worth recording for anyone reading the concurrency story: the batch itself was never the hazard. Both dialects' `TransactionGroup` acquire their own dedicated pooled connection — `new sql.Transaction(pool)` on SQL Server, `pool.connect()` then `BEGIN` on Postgres — and neither reads the provider's transaction fields. Submitting groups concurrently was already safe; the fallback was the only place the shared state was touched, and therefore the only thing standing between batched writes and concurrency.

  Two behavioural consequences worth stating plainly, because both are invisible from throughput alone.

  **Per-record failure attribution moves to the group.** An enrolled `Save()` returns true immediately and subscribes to `TransactionNotifications$` for finalization, so the `if (!saved)` check and its dead-letter attribution in `CreateRecord` / `UpdateRecord` / `DeleteRecord` do not run under batching. Every server-side rejection surfaces instead as a whole-group failure and costs a full batch re-apply through the record-by-record fallback. That is the designed degradation and it is correct — but the steady-state cost is real: a batch containing a persistently poisonous row does roughly twice the work on every run, indefinitely, and the only signal is that throughput never improves. A connection seeing no gain from `writeMode: 'batched'` should be read as "something in these batches fails every time", not as "batching does not help here".

  **Entities whose identity is a single auto-increment column are never enrolled.** A batched `Save()` returns before the row exists, and the caller reads the primary key immediately afterwards to build the record map. That is safe for the shapes sync produces — `NewRecord()` client-generates the UUID for a single `uniqueidentifier` key, and a composite or soft key takes its values from the mapped fields before the save — but an identity column has no value until the insert executes, which would write a blank `EntityRecordID` and reintroduce exactly the duplicate-on-every-sync failure the record-map code documents. Such an entity is therefore left out of the group and saves immediately: one round trip slower for that entity, and impossible to get silently wrong.

  Now that the providers can honour it (MJ#4087), the engine arms `BatchedSubmit` on the group it creates — so a batched batch travels as ONE round trip rather than one per item. Without that flag the group is atomic but still serial, which is the pre-existing behaviour and why this could land in either order.

  Batching is decided per ENTITY MAP, not only per connection. A map whose target's whole identity is server-assigned (a single auto-increment primary key) can never enrol a record, so batching it would create a group that stays empty — and because the batched branch skips `BeginTransaction` on the strength of a group existing, that batch would run non-atomically while an empty `Submit()` reported success. Such a map takes the transactional path instead and gets real atomicity. The per-record enrolment guard stays as well: it is total at the seam, which is where an entity whose metadata could not be resolved gets its answer.

- 2c8fbc7: Report per-object progress during discovery sampling

  Sampling is the expensive half of discovery — one read-path fetch per object — and it emitted
  nothing between the stage's start and its completion. A 23-object source looked exactly like a
  5-object one: a stage that had started, for an unbounded stretch, with no way to tell slow
  progress from a wedged run.

  `StageIntrospect` now emits a heartbeat per object it samples, carrying `processed` / `totalKnown`
  / `skipped` and a message that stands on its own (`Sampling "Invoice" (3 of 23)`), so a consumer
  that renders only the text still reads correctly.

  Two details that make the number trustworthy rather than merely present:
  - The denominator is the union both sampling passes will walk — in-scope runtime objects plus
    in-scope declared ones — computed before the first sample. Counting per-loop would show
    "1 of 2" and then restart when the declared-only pass began, revising the total upward under a
    user who is watching it.
  - Announcements are keyed by object name, so a connector that surfaces the same object twice
    cannot walk the count past its own denominator ("3 of 2").

  An exhausted sampling budget still walks the count to the end and reports the passed-over objects
  as `skipped`; freezing the count where sampling stopped would leave a completing stage looking
  identical to a wedged one.

  No new event type — `heartbeat` and its counts already exist, and readers already derive the
  latest counts from the stream.

- 4f20e10: An object the account cannot serve no longer advances its watermark.

  The `OBJECT_UNAVAILABLE` branch broke out of the fetch loop leaving `fetchCompletedCleanly` true, so
  control fell into the clean-fetch branch and treated a map that fetched **zero records** as one that
  had seen the complete set. On a full sync — and on a first encounter, where no watermark row exists
  yet — that minted a wall-clock `Timestamp` watermark. When the account later enabled the object, the
  next incremental filtered `modified > <the moment of the failed fetch>` and permanently missed every
  record that already existed, destroying the self-healing this path exists to provide. The same fall-
  through also ran orphan detection on an empty result and, under partition reconcile, overwrote the
  stored rollup snapshot with an empty map.

  The map still ends successfully with its single warning and no retry ladder — only the consequences
  of "we saw everything" are withheld. The warning is also now filed under the object name rather than
  the literal `'sync'`, matching every sibling warning, so per-object filtering works.

- ec71199: Mid-run watermark durability floor — the watermark twin of the keyset checkpoint. A watermark-based connector had no durable position at all until its run ended: a SIGKILL / OOM / container recycle mid-object threw away hours of applied batches, and the next run re-fetched the entire window from the last completed run's watermark. The 25-batch checkpoint now also persists the max watermark seen (`currentWatermark` only advances at the end of a fully-applied batch, so the floor can never point past an unwritten record). The floor is gated on no page-skip gap having occurred — a skipped page can hold records behind the max watermark seen, i.e. a hole behind the floor — and a floor already written is retracted to the pre-run value the moment the first gap appears, restoring the exact hold semantics the post-loop save has always had. Keyset connectors (their position is the seek key) and partition-reconcile maps (their watermark row stores the rollup snapshot) are excluded. `WatermarkService.RestoreValue` is new, accepting null because the prior state may be "no watermark yet".
- 1f66f31: A completed sync's watermark is stored as a Timestamp again, not left typed as a Cursor.

  The watermark row is shared with the keyset resume position, which flips `WatermarkType` to
  `'Cursor'` mid-run. Creating a watermark stamps `'Timestamp'`, but updating one set only the value
  and `LastSyncAt` — so an entity map that saved a keyset cursor mid-run and then completed cleanly
  was left holding a timestamp value still typed as a cursor. `Load`'s consumers read the type to
  decide what the value means, so the next run could hand that timestamp back to the connector as a
  seek key.

  `UpdateExistingWatermark` now restores `WatermarkType='Timestamp'`, matching what creation already
  did. `RestoreValue` stays type-preserving on purpose: it undoes a mid-run durability floor, it does
  not declare a run complete.

- c4e98ce: Enforce within-batch ExternalID identity before mapping.

  ExternalID is the identity the record map keys on, so two records in one batch carrying the same one
  are two observations of a single source record — never two rows. The write path cannot detect this:
  it decides insert-vs-update by asking whether the identity exists in the DATABASE, and for a
  first-time record neither copy does, so both insert and the pair re-inserts on every later sync. The
  existing fingerprint guard only catches a batch repeated in full (the infinite-loop case), not
  duplicates inside one batch.

  Measured on a live tenant: one object held 54,119 rows for 42,519 distinct keys — 11,632 excess,
  across 11,200 duplicate groups that were byte-identical on every captured column and written within
  the same second, i.e. the source listed the same element twice inside one batch.

  The engine now collapses duplicate identities per batch, keeping the last occurrence (upsert
  semantics: the later entry is the more recent observation), and reports the count as a
  `DUPLICATE_IDENTITIES_IN_BATCH` warning rather than silently — a connector emitting duplicate
  identities is a defect worth fixing at its source. Records with no ExternalID pass through
  untouched, since collapsing those would merge unrelated rows.

- Updated dependencies [834f8d7]
- Updated dependencies [a987913]
- Updated dependencies [e533ce5]
- Updated dependencies [b1b24d7]
- Updated dependencies [2c826f7]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [b7819d2]
- Updated dependencies [394d276]
- Updated dependencies [c42c0e8]
- Updated dependencies [4586215]
- Updated dependencies [197fdf8]
- Updated dependencies [67e4c9e]
- Updated dependencies [1a2ce13]
- Updated dependencies [0d3094c]
- Updated dependencies [255d506]
- Updated dependencies [0ec1980]
- Updated dependencies [1940a4d]
- Updated dependencies [07cb22e]
- Updated dependencies [1d2ffd4]
- Updated dependencies [711c208]
- Updated dependencies [e2ad3c0]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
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
- Updated dependencies [38d4482]
- Updated dependencies [052b4c7]
- Updated dependencies [8ec1515]
- Updated dependencies [9a905e8]
- Updated dependencies [f5ec13b]
- Updated dependencies [50987c4]
- Updated dependencies [c996a56]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [8d880cc]
- Updated dependencies [1fa6f6b]
- Updated dependencies [cefc302]
- Updated dependencies [841e6ea]
- Updated dependencies [394d276]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [e7b4833]
- Updated dependencies [080f4cd]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [d66a26a]
- Updated dependencies [c643ba3]
- Updated dependencies [e9e9873]
- Updated dependencies [1d88e00]
- Updated dependencies [647bd71]
- Updated dependencies [8288711]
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
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [8ad04e8]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [98841bb]
- Updated dependencies [53c341c]
- Updated dependencies [b46330e]
- Updated dependencies [fccd0b2]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [0db4f4f]
- Updated dependencies [53d256f]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [cf2484c]
- Updated dependencies [7f3c60c]
- Updated dependencies [97aefcc]
- Updated dependencies [0967ba7]
- Updated dependencies [f5ec13b]
- Updated dependencies [de343b5]
- Updated dependencies [5fc861f]
- Updated dependencies [1748491]
- Updated dependencies [4cdfdcf]
- Updated dependencies [7fefca2]
- Updated dependencies [a1a8989]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
- Updated dependencies [905820a]
- Updated dependencies [ca3657d]
- Updated dependencies [1bd9674]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [d078c54]
- Updated dependencies [7fcdc2d]
- Updated dependencies [15319b4]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
- Updated dependencies [ca4feb4]
- Updated dependencies [1c0d586]
  - @memberjunction/global@6.1.0
  - @memberjunction/core@6.1.0
  - @memberjunction/core-entities@6.1.0
  - @memberjunction/integration-engine-base@6.1.0
  - @memberjunction/integration-pk-classifier@6.1.0
  - @memberjunction/integration-progress-artifacts@6.1.0

## 6.1.0-edge.7

### Patch Changes

- Updated dependencies [a987913]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [c996a56]
- Updated dependencies [c996a56]
- Updated dependencies [076fa5d]
- Updated dependencies [cf2484c]
- Updated dependencies [97aefcc]
- Updated dependencies [4cdfdcf]
- Updated dependencies [7fcdc2d]
  - @memberjunction/core-entities@6.1.0-edge.7
  - @memberjunction/core@6.1.0-edge.7
  - @memberjunction/global@6.1.0-edge.7
  - @memberjunction/integration-engine-base@6.1.0-edge.7
  - @memberjunction/integration-pk-classifier@6.1.0-edge.7
  - @memberjunction/integration-progress-artifacts@6.1.0-edge.7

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

- Updated dependencies [2c826f7]
- Updated dependencies [b7819d2]
- Updated dependencies [197fdf8]
- Updated dependencies [67e4c9e]
- Updated dependencies [0d3094c]
- Updated dependencies [0ec1980]
- Updated dependencies [43f9133]
- Updated dependencies [2cc08e1]
- Updated dependencies [2d14c62]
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
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [7f3c60c]
- Updated dependencies [1748491]
- Updated dependencies [7fefca2]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
  - @memberjunction/core-entities@6.1.0-edge.6
  - @memberjunction/core@6.1.0-edge.6
  - @memberjunction/global@6.1.0-edge.6
  - @memberjunction/integration-engine-base@6.1.0-edge.6
  - @memberjunction/integration-pk-classifier@6.1.0-edge.6
  - @memberjunction/integration-progress-artifacts@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- 323df0f: Adaptive per-connection fetch concurrency gate. The engine can fire more simultaneous vendor fetches than the account's concurrency grant allows (lanes × prefetch), and vendors that govern by concurrent requests answer the overflow with long backoffs served inside the fetch — invisible to every resource metric because a backoff is idle. The gate caps simultaneous in-flight fetches per company integration with a FIFO queue, and its cap is adaptive: it halves when a throttle is reported (including throttles a connector absorbed in its own retry and surfaced via ctx.RateLimitReport) and creeps back up by one on clean outcomes, clamped at the ceiling — so it converges on the account's real grant with zero configuration. **Opt-in:** the gate only exists when a ceiling is declared — a per-connection `Configuration.fetchConcurrency` override or the connector's `MaxConcurrencyHint`. Connectors that declare neither are completely ungated, byte-for-byte the previous behavior.
- 405c035: `syncConcurrency` now applies to writes, not just fetches.

  Opting into concurrency already made the apply path give up batch atomicity — on that path each
  record auto-commits on its own pooled connection specifically so concurrent streams cannot collide
  on a held transaction — and then applied the records one at a time anyway. The caller paid the price
  of concurrency and received none of it.

  The transaction-free path now runs a bounded pool of workers pulling from a shared cursor, capped by
  the requested `syncConcurrency` (clamped to 16). A fixed pool rather than `Promise.all` over the
  batch, because 500 simultaneous saves would swamp the connection pool.

  Both error behaviours are preserved: a poison record is still dead-lettered while its siblings
  commit, and a `SchemaNotGeneratedError` still fail-stops the whole map — now by stopping the workers
  at their next pull rather than grinding through the remaining records against a table that does not
  exist. `ApplyRecords` takes the concurrency as a defaulted trailing parameter, so the serial path and
  any caller that does not pass it are unchanged.

- b9a8324: An operator can bound how much a batched apply holds in memory.

  A batched write group holds every enrolled record's rendered SQL and parameters until `Submit`, so
  peak memory for an apply is roughly (maps in flight × group size × row size). With wide rows that is
  the largest allocation a sync makes, and a box that has run out of heap has no way to trade a little
  throughput for headroom.

  `MJ_INTEGRATION_BATCH_FLUSH_AT` sets a ceiling on deferred writes per group: on reaching it the
  group is submitted and replaced mid-batch.

  Unset — the default — means no mid-batch flush at all, so a batch remains exactly one group and one
  transaction. That default is deliberate: splitting a batch into several transactions is a real
  trade, since an earlier flush stays committed if a later one fails. The per-record fallback that
  follows a failed batch is idempotent, so the split is recoverable, but it is no longer
  all-or-nothing — which is why it happens only when explicitly asked for.

- ff1b875: Discovery: bound the keyless-parent sample to the classifier's significance floor.

  When a REST template-var child is sampled, its parent chain is walked lazily — the leaf's record target is the only bound, and it propagates all the way up. The one exception is a parent that declares no primary key: it cannot be descended into until its key is classified from its own rows, so some rows must be read up front.

  That read was sized to the leaf's target (default 500). The value-statistic classifier's significance floor is 50 rows, and above it more rows buy no additional verdict — so up to 10x the needed parents were fetched before a single child record was yielded. Because a parent may itself be a template-var child, each of those rows is a fetch that recurses up every level above it, multiplying the over-pull by the chain's depth.

  The buffer is now `min(target, 50)`. The resolved key is a local addressing decision used only to build child URLs — it is never persisted as the parent's primary key, which comes from that parent's own first-class discovery pass — so the extra rows were being spent on a throwaway verdict. Sampling accuracy is unchanged (50 is the floor the classifier itself applies, and the same floor every top-level object's key decision uses), and the declared-key path is untouched.

- 653c51d: A discovery sample that degrades to the catalog description now says so.

  When streaming fails, `DiscoverFieldsViaFetch` falls back to single-sample `DiscoverFields` — the
  catalog's own description, which carries no observed widths. The fallback was announced only to the
  console, so from the pipeline's side it was indistinguishable from a successful sample: the method
  returned fields and the run recorded a discovery that succeeded. The object then kept whatever width
  its catalog guessed, and every longer value it later received was dropped at sync time as a string
  overflow.

  `DiscoverFieldsViaFetch` takes an optional `OnFallback` notifier, and the creation pipeline passes
  one that emits a `discover-fields-fallback` stage error naming the object and what is unknown for
  that run. Behaviour is otherwise unchanged — the fallback still happens, callers that pass no
  notifier are byte-identical, and a throwing notifier cannot turn a degraded discovery into a failed
  one.

- 716b930: Discovery samples the union of declared and runtime objects, and honours a scoped introspection.

  Sampling was reachable only through a `DiscoverObjects` hit: the loop that sampled iterated the
  runtime list, so a declared object the connector does not re-surface at runtime — the normal shape
  for a catalog-driven connector, and for every object when `DiscoverObjects` fails — was never
  sampled. It kept whatever width the catalog guessed, which is how a column declared at 255 drops
  every longer record at sync time, and it could only gain undeclared columns later, one sync at a
  time, through the overflow path.

  `StageIntrospect` now iterates declared ∪ runtime, sampling each object exactly once through a
  single extracted `SampleDeclaredObjectInPlace`. A `DiscoverObjects` failure is no longer total —
  the declared catalog is already in hand, so those objects are still sampled — and the failure is
  recorded on the Introspect checkpoint as `discoverObjectsFailed` so a consumer can tell "the source
  has no other objects" from "we never got to ask". A scoped introspection's `ObjectNames` filter now
  also applies to the runtime pass, which previously pulled and sampled the whole catalog anyway.

  Merge direction is unchanged: sampling fills gaps and widens, never overrides, and a sampling
  failure leaves the declaration exactly as it was.

- fa616d3: Discovery samples the source for every declared object, and merges what it sees without overriding what was declared.

  Streaming records at introspect time used to happen only for an object that arrived with no fields. That is a gate on the wrong question: sampling answers three, and a declaration can only pre-answer one of them.

  | question                                    | can a declaration answer it?                   |
  | ------------------------------------------- | ---------------------------------------------- |
  | what is the primary key?                    | **yes** — a declared key is authoritative      |
  | which fields does the source actually send? | no — a catalog lists what the vendor documents |
  | how wide are the values?                    | no — only the data knows                       |

  So an object declared with fields and a key was never sampled. Its undeclared columns arrived later through the custom-overflow path, one sync at a time, and its widths were whatever the catalog guessed — a column declared 100 wide against 900-wide data is not slow discovery, it is a truncation or a migration written by hand afterwards.

  Sampling is now unconditional, and the merge is deliberately one-directional — it fills gaps and widens, never overrides:
  - **Primary key** — a declared key wins outright, even when the sample nominates a different column. Overriding it is how a child table ends up keyed on its parent's foreign key. An observed key is adopted only when none was declared.
  - **New fields** — an observed field absent from the declaration is added, so its column exists at RSU time instead of appearing in overflow after a sync.
  - **Widths** — effective length is `max(declared, observed)`, and an unbounded declaration beats any measured number. Never shrink: shrinking is the one outcome that loses data.
  - **Everything else** — labels, descriptions, types, nullability, relationships — the declaration stands. A sampled type is inferred from a handful of values; a declared one was written down.

  A fetch failure leaves the declaration exactly as it was, so the worst case is the behaviour that shipped before, and the error now says which of the two losses occurred — an object with no fields at all cannot sync until sampling succeeds, whereas one with a declaration merely runs with unknown widths for that run.

  This supersedes the narrower fix that widened the gate to "no fields, or no key": the gate is gone, and the key rule it introduced is preserved as the primary-key rule above.

- 79afbff: Discovery can now sample a multi-var child — and everything beneath it — when the tuple is provable.

  A child whose APIPath carries two or more template vars was deferred outright, and the deferral
  CASCADED: not just `/a/{aId}/b/{bId}/d` itself but every descendant of it got no sampling at all —
  no custom columns, no observed widths, and an object with no declared primary key was dropped
  entirely, since sampling was its only route to one.

  Real multi-var paths are overwhelmingly NESTED (`/campaigns/{cid}/funds/{fid}/gifts`, where funds is
  itself a child of campaigns), and a streamed record of that innermost parent already carries the
  whole tuple — its own id natively, its ancestor's tagged on by the recursion one level down. The new
  sampler resolves every var, streams the innermost candidate parent, and substitutes ALL vars from
  each record's own fields. A record that cannot fill every var is skipped; a candidate that proves
  barren over a bounded probe is abandoned for the next; when no candidate covers, the child adjourns
  to declared-only fields exactly as before.

  The old deferral's constraint still holds absolutely: no partial substitution ever leaves the
  process, and genuinely independent parents (neither knows the other's key) still adjourn — valid
  pairs are unknowable from data, and guessing them is the malformed-request bug the deferral existed
  to prevent. The difference is that a subtree now only dies when its tuple is genuinely unknowable,
  not whenever an ancestor merely had two parents.

- e3a1425: An object the account cannot serve no longer fails loudly on every sync.

  A vendor catalog lists record types a given account has not enabled. Asking for one returns the same
  error every run, forever, and treated as a fetch failure it costs an error event and a retry ladder
  per object per run — 71 such objects on one live connection produced 71 hard failures every sync,
  burying the real ones.

  The engine now recognises the signal as its own kind: `ObjectUnavailableError`, or any error carrying
  `code === 'OBJECT_UNAVAILABLE'` so a connector can classify one without a peer version bump. The map
  ends cleanly with a single warning — no retry ladder, no `FETCH_INCOMPLETE`, watermark untouched.

  The verdict is deliberately NOT persisted between runs. Remembering it would save one probe per
  object per run, and the object count in any real system is small enough that the trade is bad: a
  stored verdict is wrong from the moment the account changes, and every scheme for noticing that — a
  recheck clock, a full-sync override, a manual-run override — is another thing to keep correct.
  Re-asking every run is self-healing by construction, with nothing to configure and no staleness.

  It is also deliberately not modelled by disabling the entity map. `SyncEnabled`/`Status` are the
  user's levers; writing to them would conflate "this account cannot serve the object" with "the user
  does not want it".

- 427fa8b: Type and nullability overlays now respect a silent source, like every other attribute already does.

  The per-attribute rule in this file is that discovered metadata wins where the source states
  something and the declaration fills the silence. Descriptions, booleans and lengths all follow it.
  `Type` and `AllowsNull` did not:
  - `MapSourceType` answers every input, including `''` and `undefined`, because its fallback has to
    produce something for a genuinely unknown column. The caller used that answer either way, so a
    describe with no type opinion rewrote a curated `datetimeoffset` or `bit` to `nvarchar` — and a
    declared `nvarchar(MAX)` to a bounded `nvarchar`, which drops records at sync time.
  - `AllowsNull ?? !IsRequired` computed `true` when the source stated neither, because `!undefined` is
    `true` — so a describe with no opinion silently turned a declared NOT NULL column optional.

  Types are hard constraints backed by real DDL, so a wrong one is a migration rather than a cosmetic
  drift. `decideTypeOverlay` and `decideNullabilityOverlay` now make both decisions explicitly, in the
  same shape as `decideBooleanOverlay`. A source that states something still wins; `IsRequired` still
  derives nullability, since that is a statement made indirectly; and a field with no declaration still
  takes the mapped value, fallback included, because there is nothing curated to protect.

- 8e469c3: Writes for different entity maps no longer queue behind each other.

  Every engine write went through one provider-wide chain. That was necessary but too broad: the
  provider holds a single transaction on a single connection, so a write issued while that transaction
  is open joins it — and the chain was the only thing preventing one batch's transaction from
  swallowing an unrelated map's watermark save. The cost was that maps syncing concurrently also
  serialized all their bookkeeping, including when no transaction existed at all.

  `WriteSerializer` replaces the chain with a two-mode lock. Work that opens the provider transaction
  runs exclusively, exactly as before. Work scoped to one entity map that opens no transaction —
  watermark bookkeeping, match resolution, and the post-batch flushes of a batched apply — runs keyed
  by entity map: different maps overlap, the same map stays ordered.

  Waits are acyclic by construction: an exclusive section snapshots the in-flight keyed work at call
  time, and a keyed call captures the barrier at call time, so nothing ever waits on work created
  after it. Chains continue past rejections, so one errored batch cannot wedge later writers.

- d10f112: Column deactivation now requires a source that DECLARED its field list complete.

  A source describes its objects in one of three shapes, and only it knows which: it names no columns
  at all, it returns only the account's CUSTOM columns, or it returns the full mapping. Only the third
  can prove a column is gone.

  That distinction was inferred from "the discovered field list came back non-empty", which cannot
  tell the second shape from the third. A source returning only custom columns therefore looked
  complete, and every standard column it did not restate became a deactivation candidate on a
  comprehensive refresh.

  `SourceObjectInfo` gains `FieldsAreAuthoritative`, and `decideAbsentDeactivations` deactivates
  columns only for objects that declared it `true`. An object that declares nothing is left alone —
  absence of evidence is not evidence of absence, the same rule the primary-key search already
  follows. Object-level deactivation is unchanged.

  The same rule now governs OBJECT deactivation, which was passing a hardcoded `IsAuthoritative: true`
  and so overrode every connector that declares its discovery partial — a refresh that did not return
  an object disabled it even for a source that cannot prove absence. It now reads the connector's own
  claim, like the field level does.

- f52be10: Fix a duplicate-record defect in the create-path prefetch elision.

  `extractMappedPrimaryKey` returns the primary key value(s) already `'|'`-joined — the same shape
  `PrefetchContentHashes` keys its `Present` set with. Two call sites instead treated that string as a
  field map and re-derived a key from it (`mappedPK[f.Name]`), which evaluates to `''` for every
  record. `provablyAbsent` was therefore unconditionally true whenever the prefetch covered the batch,
  `existed` was permanently false, and any existing row reaching the create path was blind-INSERTed
  instead of loaded and updated — a silent duplicate row on soft-primary-key tables, a duplicate-key
  error on hard ones. It also made both content-hash skips on that path unreachable, since they sit
  behind `existed`.

  Reachable whenever an existing row reaches `CreateRecord`: a cleared record map, a new
  CompanyIntegration over pre-existing rows, a `Create` verdict from matching, or `UpdateRecord`'s
  unmatched fallback.

  Both sites now use `mappedPK` directly. The decision moves into `isProvablyAbsent` so it can be
  tested against the real extractor's output rather than a re-implementation of it, and `CreateRecord`
  now records a key it creates into `Present` — a mid-batch flush commits part of a batch, and the
  per-record fallback re-applies that batch against the same precheck, where an already-inserted row
  would otherwise still "prove" absent.

  The regression was invisible to its own tests: they stubbed `extractMappedPrimaryKey` with an
  object-returning fake while the real method returns a string, and asserted the buggy expression's
  source text rather than its behaviour. The suite now drives the real extractor, the real prefetch and
  the real decision end to end, including the duplicate scenario and composite keys.

- 4f7f929: Pipelined page prefetch for cursor-paged connectors. The fetch loop was strictly serial — fetch page, process page, fetch next — even though the next cursor is known the moment a page arrives. The next page now starts downloading while the current one is mapped and written, hiding the shorter leg under the longer (~20-30% cycle reduction measured at a ~6s fetch / ~1-2s process split). Cursor mode only; offset/page modes interact with gap-skip resume and stay serial. The prefetch runs through the same governed envelope as a loop-top fetch (rate limiter, adaptive fetch gate, timeout, transient-only retry, once-per-episode throttle reporting), it is built from the fully advanced position (NextPage/NextOffset/NextCursor/NextAfterKeyValue — a stale AfterKeyValue would make a keyset connector re-run the previous seek and stop at exactly two server pages), and a drifted cursor discards it rather than consuming the wrong page. Kill switch: MJ_INTEGRATION_PREFETCH=off.
- 87aa62a: A batch that already proved a row absent no longer re-checks it per record.

  Each apply batch queries the destination for the rows it is about to touch. `CreateRecord` then
  asked again, one record at a time, with an `InnerLoad` — a `SELECT *` returning every column
  including any `NVARCHAR(MAX)` — usually to discover the row is not there. On a first full sync that
  is one wasted round trip per record.

  The prefetch now also asks about create-path keys (the key the mapped fields carry, which is exactly
  what `CreateRecord` was about to probe) and returns three separate facts: the stored content hashes,
  the set of keys proven to EXIST, and whether the query covered every record in the batch. Presence is
  tracked separately from hashes on purpose — a row can exist while carrying no hash, and conflating
  the two would turn an update into a duplicate insert.

  `CreateRecord` skips its existence load only when absence is proven: the batch covered every record
  AND this key was missing from the result. A partial prefetch, a failed query, or a
  destination-generated key all mean "unknown", and fall through to the load exactly as before.

- 595c945: The absence-proof prefetch now passes `IgnoreMaxRows`, so a row-limit default can never truncate it.

  A plain `RunView` is not unbounded — it falls back to the entity's `UserViewMaxRows`, which defaults
  to 1000. The prefetch's result is what `CoversWholeBatch` absence proofs are judged against, and
  coverage is computed from the request side, never reconciled with the response length: a silently
  truncated response would mark every existing row beyond the cap "provably absent" and re-INSERT each
  as a duplicate on every sync. Today the apply batch (500) happens to sit under the default cap, so
  nothing fires — a 2× margin defended by nothing. This engine already documents the identical trap on
  its push side and fixes it the same way.

- 64915b9: Discovery samples ~50 records per table by default, not 500.

  Sampling exists to answer three questions, and 50 rows fully answers two of them: a statistically
  significant primary key (50 IS the classifier's significance floor — more rows change no verdict) and
  which custom columns exist in the data. Only the third, the largest observed string, benefits from
  more rows, and it has its own safety nets: the width bucket pads to twice the observed maximum, the
  overlay only ever grows a width, and a value that overflows at sync time is recorded as a widening
  candidate rather than lost.

  Paying ten times the discovery time on every object of every connection to sharpen one answer in
  three is the wrong default. On a large catalog that difference is the difference between a discovery
  a person will wait for and one they won't.

  The default is now sourced from `PK_STAT_MIN_ROWS_FOR_SIGNIFICANCE` rather than restated, so the
  sample target and the floor it is chosen to match cannot drift apart. The precedence chain is
  unchanged — explicit options, then per-connection `discoveryMaxRecords`, then
  `MJ_INTEGRATION_DISCOVERY_MAX_RECORDS`, then this default — so a connection that wants deeper width
  fidelity raises it.

- 5c1d762: A row whose content hash goes stale is repaired once, instead of losing its fast path forever.

  When a source stops sending a column, the mapper OMITS the absent key rather than mapping it to null
  — a missing value is not a null value. The recomputed content hash therefore differs from the stored
  one, so the hash fast path correctly does not skip. But `SetEntityFields` never touches that column
  either, so the entity is not dirty and the unchanged-record skip fires instead — and that path never
  refreshes the stored hash.

  The mismatch was permanent. That row lost the content-hash fast path for good, paying a full load and
  a field-by-field compare on every sync from then on, until some other field happened to change.

  A stale hash now counts as sync state needing repair, alongside a tombstone or an error status: one
  write brings the stored hash back in line with what is actually being mapped, and every later sync
  skips the row cheaply again. It deliberately does not conclude the column is gone — absence in the
  data is not evidence of absence in the schema, and the column's value is left exactly as it is.

- 905820a: Sync-scoped write-side-effect suppression. Record Changes and geocoding are per-write side effects, but the only way to relieve a high-volume writer of them was turning the entity flags off — which also turns them off for every human and API writer of the same entities, permanently. New `EntitySaveOptions.SkipRecordChanges` / `SkipGeoCoding` (and `EntityDeleteOptions.SkipRecordChanges`) scope the suppression to the individual save: providers omit the audit-row wrap and the geocode side trip for saves that carry the options, and only those. The sync engine sets them on its own writes when the connection asks via `Configuration.writeSideEffects === 'suppressed'` — fail-closed: absent or malformed configuration keeps the side effects on, and a save outside a suppressing sync run can never carry them. Materially identical to flags-off for the sync's writes; invisible to every other writer. The delete option is mirrored onto the GraphQL `DeleteOptionsInput` because the schema-sync gate requires every `EntityDeleteOptions` field to appear there, but it is **not honoured over the wire**: every wire entry point sanitizes it back to false and logs the attempt, because suppressing an audit row is a higher privilege than `entity:delete` — the only authorization a delete mutation performs. That keeps delete at exact parity with save, whose options have no GraphQL input type at all.
- cc474d5: A sync batch can send its writes together instead of one at a time.

  The apply loop already made a batch atomic — `BeginTransaction`, apply each record, `Commit`. But atomicity is not batching: each record's `Save()` still sent its own statement, so N records cost N round trips, and on a high-latency link the round trip is the write ceiling.

  A `TransactionGroup` closes exactly that gap. Enrolling an entity in one makes `Save()` defer its **write** to `Submit()` while still doing everything else it does — validation, row-scope checks, `GenerateSaveSQL` producing the generated CRUD procedure call, Record Changes, and `OnAfterSaveExecute` when the result returns. The statements then travel together.

  This is the distinction that matters: the speed comes from _how the SQL travels_, not from skipping what the SQL does. Writing rows directly reaches similar numbers by not calling the procedures at all, and pays for it with every stored-procedure side effect, every Record Changes row, and every save event — including the cache-invalidation events that `TrustLocalCacheCompletely` is justified on.

  Opt-in per connection via `Configuration.writeMode === 'batched'`, and it fails closed: absent, unparseable, wrongly-typed or unrecognised configuration keeps the proven per-record path, so the default never changes underneath an existing tenant. A group that fails to commit routes into the same handler a thrown error does, so the existing degradation is reached by both shapes — counters restored from the batch snapshot, queued record maps discarded, and the batch re-applied record-by-record so one poison record cannot cost its healthy siblings.

  The group rides the run's `AsyncLocalStorage` context rather than a threaded parameter, for the reason that context already exists: the entity is constructed several frames below the code that owns the batch.

  Requires the batched submit in `@memberjunction/sqlserver-dataprovider` and `@memberjunction/postgresql-dataprovider` to be the thing that makes it one round trip; without those a group is atomic but still serial, which is today's behaviour.

  Batched writes no longer force concurrency 1.

  The write mutex existed because the shared provider connection holds one transaction at a time, and it wrapped the whole apply block. For `BeginTransaction` + per-record `Save()` that is right — the transaction is open across the batch. For a batched batch it is not: a `TransactionGroup` is an in-memory list until `Submit()`, so enrolling an entity validates, checks row scope, renders the CRUD procedure call and parks it without a statement travelling or a transaction opening. Only `Submit` touches the connection.

  So the whole apply block was being serialized on account of work that never needed it, and the cost was the thing batching exists for: maps could not overlap on fetching, paging, transforming or enrolling, because they were queued behind each other's writes.

  The batched path now takes the mutex only around the writes — the group's `Submit`, the reconciled-skip touch, and the record-map flush. One transaction is still in flight at a time, so the invariant is unchanged; what changes is that everything which never touched the connection now runs in parallel.

  Each batch keeps its OWN group, in its own `AsyncLocalStorage` scope. Assigning onto the shared run context would be a single slot, and the moment two maps overlap the second would overwrite the first's group and enrol its records into the wrong batch. Per-batch scoping also keeps failures isolated: a poison record fails the group its own map owns, and a map applying alongside it is untouched — no shared transaction means no way for one map to make another fail.

  Nesting the mutex is deliberately avoided rather than merely unused: the inner call waits on a chain that already contains the outer one, so it would hang instead of erroring. Under the outer mutex the writes are already serialized and run inline; the batched path takes it per write. That hazard is covered by a test, because a deadlock leaves nothing to read.

  Batching follows `writeMode`, not concurrency.

  Gating the decision on `useTransaction` — which is `getSyncConcurrency(config) <= 1` — would have meant batching only ever engaged at concurrency 1, the exact tradeoff this change exists to remove. Raising concurrency would silently drop every record back onto the per-record pool, and nothing in the sync reports that: throughput simply fails to improve, which is indistinguishable from the feature not helping.

  Batching is a property of how the writes travel; concurrency is a property of how many maps fetch at once. They are independent, so the decision follows `writeMode` alone and the batch-atomic branch is entered whenever writes are batched. A batched batch is atomic by construction — the group is one transaction — so entering that branch is what it already meant; at concurrency above 1 the atomicity is per entity map, and a group failure still degrades to the record-by-record retry.

  The per-record fallback no longer opens a provider transaction when writes are batched.

  With batching decoupled from concurrency, the degradation path became reachable with more than one entity map in flight — and it was the one piece of the batched path still reaching for the provider's transaction. That state is not per-caller: `_transactionDepth`, the active transaction and the savepoint counter are single fields on the one shared provider instance. A second concurrent caller therefore reads a depth of 2, treats itself as nested and issues `SAVE TRANSACTION` against a transaction the first caller may already have committed; the depth it leaks then fails every later query on that connection with "Transaction has not begun. Call begin() first." The corruption outlives the sync, because the provider is shared with everything else reading through it.

  The transaction was not buying anything to begin with. `ApplySingleRecord` performs exactly one write — a create, an update or a delete; record maps are queued into `RecordMapBatch` and flushed set-based afterwards — so there is no multi-statement unit for a transaction to make atomic. A single statement either commits or it does not, and the retry's next attempt starts clean whether or not a rollback was issued against a transaction that never held anything.

  So when writes are batched the fallback now applies each record on auto-commit. The write itself is unchanged — the same `ApplySingleRecord`, the same `Save()`, the same generated CRUD procedure, the same Record Changes — it simply stops opening a transaction around one statement. This is what the concurrent non-batched path has always done, through the same call, which is the evidence that the shape is sound rather than merely smaller.

  The sequential path keeps the per-record transaction exactly as before: there the engine owns the provider on its own, so the shared counter cannot be raced, and a deadlock or momentary timeout still rolls back and retries clean. The behaviour is selected by the caller rather than inferred, and the default is the sequential one, so a path that has not been considered keeps today's semantics.

  Worth recording for anyone reading the concurrency story: the batch itself was never the hazard. Both dialects' `TransactionGroup` acquire their own dedicated pooled connection — `new sql.Transaction(pool)` on SQL Server, `pool.connect()` then `BEGIN` on Postgres — and neither reads the provider's transaction fields. Submitting groups concurrently was already safe; the fallback was the only place the shared state was touched, and therefore the only thing standing between batched writes and concurrency.

  Two behavioural consequences worth stating plainly, because both are invisible from throughput alone.

  **Per-record failure attribution moves to the group.** An enrolled `Save()` returns true immediately and subscribes to `TransactionNotifications$` for finalization, so the `if (!saved)` check and its dead-letter attribution in `CreateRecord` / `UpdateRecord` / `DeleteRecord` do not run under batching. Every server-side rejection surfaces instead as a whole-group failure and costs a full batch re-apply through the record-by-record fallback. That is the designed degradation and it is correct — but the steady-state cost is real: a batch containing a persistently poisonous row does roughly twice the work on every run, indefinitely, and the only signal is that throughput never improves. A connection seeing no gain from `writeMode: 'batched'` should be read as "something in these batches fails every time", not as "batching does not help here".

  **Entities whose identity is a single auto-increment column are never enrolled.** A batched `Save()` returns before the row exists, and the caller reads the primary key immediately afterwards to build the record map. That is safe for the shapes sync produces — `NewRecord()` client-generates the UUID for a single `uniqueidentifier` key, and a composite or soft key takes its values from the mapped fields before the save — but an identity column has no value until the insert executes, which would write a blank `EntityRecordID` and reintroduce exactly the duplicate-on-every-sync failure the record-map code documents. Such an entity is therefore left out of the group and saves immediately: one round trip slower for that entity, and impossible to get silently wrong.

  Now that the providers can honour it (MJ#4087), the engine arms `BatchedSubmit` on the group it creates — so a batched batch travels as ONE round trip rather than one per item. Without that flag the group is atomic but still serial, which is the pre-existing behaviour and why this could land in either order.

  Batching is decided per ENTITY MAP, not only per connection. A map whose target's whole identity is server-assigned (a single auto-increment primary key) can never enrol a record, so batching it would create a group that stays empty — and because the batched branch skips `BeginTransaction` on the strength of a group existing, that batch would run non-atomically while an empty `Submit()` reported success. Such a map takes the transactional path instead and gets real atomicity. The per-record enrolment guard stays as well: it is total at the seam, which is where an entity whose metadata could not be resolved gets its answer.

- 2c8fbc7: Report per-object progress during discovery sampling

  Sampling is the expensive half of discovery — one read-path fetch per object — and it emitted
  nothing between the stage's start and its completion. A 23-object source looked exactly like a
  5-object one: a stage that had started, for an unbounded stretch, with no way to tell slow
  progress from a wedged run.

  `StageIntrospect` now emits a heartbeat per object it samples, carrying `processed` / `totalKnown`
  / `skipped` and a message that stands on its own (`Sampling "Invoice" (3 of 23)`), so a consumer
  that renders only the text still reads correctly.

  Two details that make the number trustworthy rather than merely present:
  - The denominator is the union both sampling passes will walk — in-scope runtime objects plus
    in-scope declared ones — computed before the first sample. Counting per-loop would show
    "1 of 2" and then restart when the declared-only pass began, revising the total upward under a
    user who is watching it.
  - Announcements are keyed by object name, so a connector that surfaces the same object twice
    cannot walk the count past its own denominator ("3 of 2").

  An exhausted sampling budget still walks the count to the end and reports the passed-over objects
  as `skipped`; freezing the count where sampling stopped would leave a completing stage looking
  identical to a wedged one.

  No new event type — `heartbeat` and its counts already exist, and readers already derive the
  latest counts from the stream.

- 4f20e10: An object the account cannot serve no longer advances its watermark.

  The `OBJECT_UNAVAILABLE` branch broke out of the fetch loop leaving `fetchCompletedCleanly` true, so
  control fell into the clean-fetch branch and treated a map that fetched **zero records** as one that
  had seen the complete set. On a full sync — and on a first encounter, where no watermark row exists
  yet — that minted a wall-clock `Timestamp` watermark. When the account later enabled the object, the
  next incremental filtered `modified > <the moment of the failed fetch>` and permanently missed every
  record that already existed, destroying the self-healing this path exists to provide. The same fall-
  through also ran orphan detection on an empty result and, under partition reconcile, overwrote the
  stored rollup snapshot with an empty map.

  The map still ends successfully with its single warning and no retry ladder — only the consequences
  of "we saw everything" are withheld. The warning is also now filed under the object name rather than
  the literal `'sync'`, matching every sibling warning, so per-object filtering works.

- 1f66f31: A completed sync's watermark is stored as a Timestamp again, not left typed as a Cursor.

  The watermark row is shared with the keyset resume position, which flips `WatermarkType` to
  `'Cursor'` mid-run. Creating a watermark stamps `'Timestamp'`, but updating one set only the value
  and `LastSyncAt` — so an entity map that saved a keyset cursor mid-run and then completed cleanly
  was left holding a timestamp value still typed as a cursor. `Load`'s consumers read the type to
  decide what the value means, so the next run could hand that timestamp back to the connector as a
  seek key.

  `UpdateExistingWatermark` now restores `WatermarkType='Timestamp'`, matching what creation already
  did. `RestoreValue` stays type-preserving on purpose: it undoes a mid-run durability floor, it does
  not declare a run complete.

- Updated dependencies [b1b24d7]
- Updated dependencies [c42c0e8]
- Updated dependencies [1a2ce13]
- Updated dependencies [1940a4d]
- Updated dependencies [1d2ffd4]
- Updated dependencies [d66a26a]
- Updated dependencies [23c2521]
- Updated dependencies [5fc861f]
- Updated dependencies [905820a]
  - @memberjunction/core-entities@6.1.0-edge.5
  - @memberjunction/core@6.1.0-edge.5
  - @memberjunction/global@6.1.0-edge.5
  - @memberjunction/integration-engine-base@6.1.0-edge.5
  - @memberjunction/integration-pk-classifier@6.1.0-edge.5
  - @memberjunction/integration-progress-artifacts@6.1.0-edge.5

## 6.1.0-edge.4

### Minor Changes

- a59e52d: Discovery can recognise a rate limit again — its throttle test could never return true.

  `IntrospectSchema` fans describes out to 8 concurrent and feeds each outcome to an AIMD controller that cuts the in-flight cap when an item reports `throttled`. It decided that by asking one question:

  ```ts
  return { ok: false, throttled: this.ExtractRetryAfterMs(err) !== undefined };
  ```

  and the base `ExtractRetryAfterMs` returned `undefined` unconditionally. So for any connector that did not override it — and for any error an overriding connector could not parse — the expression was `undefined !== undefined`, permanently false. The fan-out stayed at 8 straight through the vendor saying to slow down.

  Two changes, both in the base class so every connector inherits them:
  - **Classifier fallback.** The throttle test now falls back to `ClassifyError`, which reads the error's own text (`rate limit` / `throttl` / `429`) — the same classifier the sync fetch path already uses for exactly this decision. A connector's parsed value still wins when it has one; this is the floor beneath it. A throttled describe also emits an `introspect.object.throttled` event, so backing off is visible rather than inferred.
  - **`ExtractRetryAfterMs` reads the standard header by default.** `Retry-After` (RFC 9110 §10.2.3) in both delay-seconds and HTTP-date forms, from headers on the error, on `error.response`, or one level into `error.cause`. Values are bounded at 5 minutes, so a vendor returning a Unix timestamp as delay-seconds cannot freeze the token bucket for millennia; anything unusable falls back to the limiter's own decrease. Deliberately not a message-text parser — inventing a delay is worse than having none, so prose signals stay the connector's job.

  Connectors that already override `ExtractRetryAfterMs` keep their own parsing and are unaffected by the new default; they gain only the classifier floor for errors their parser returns nothing for.

  Ordinary describe failures are still not throttles: cutting concurrency on every error would make a permissions problem look like a rate limit.

- a04d5c9: A restart no longer turns concurrent syncs into a queue.

  Syncs are **started** concurrently — `processRSUPendingWork` launches each connector's `RunSync` without awaiting it — and were **resumed** serially: `ResumeOrphanedSyncs` awaited `ExecuteEntityMaps` + `FinalizeRun` inside its loop. So a restart silently converted a parallel workload into a queue ordered by whatever `RunView` happened to return, and the slowest connector became a head-of-line block for every other connector on the workspace. If it never finished, they never started.

  Observed live: a restart orphaned three syncs. One resumed and was still running five hours later; the other two (99,463 and 13,238 rows) never began. Nothing in the logs said so, because nothing had failed — they had never been reached. From outside the process a queued run and a crashed one are indistinguishable: `IsInFlight: true`, `CompletedAt: null`, counters frozen at the instant of the restart. The absence of an error is the only tell.

  The loop body is now `ResumeOneOrphanedRun` (line-for-line unchanged), run through a bounded pool. What is **not** parallelised: the write section stays serialized by `runWriteExclusive` — all maps share one provider connection with singular transaction state — and per-CompanyIntegration exclusion stays via the `activeSyncs` lock each resume takes. What overlaps is what overlapped before the restart: different connectors waiting on different sources.

  Bounded (default 4, `MJ_RESUME_CONCURRENCY` to override) rather than unbounded, because a workspace is one Node process: concurrency buys overlap on waiting, not more CPU, and a boot that adopted fifty runs at once would trade one pathology for another. A junk/zero/negative override falls back to the default rather than to 1 — silently restoring serial behaviour on a typo is the one outcome this must not have.

  The pool never stops early: one resume's failure costs exactly that resume, and the first error is rethrown only after every run has had its turn. Abandoning the queue on one bad item would recreate the head-of-line failure in a different shape.

### Patch Changes

- 6242df1: A transport failure is retryable again: read the error's `cause` chain, not just its message.

  `fetch` (undici) reports EVERY transport failure as the bare message `fetch failed` and puts the
  real reason — `ECONNRESET`, `ENOTFOUND`, `EAI_AGAIN`, `UND_ERR_SOCKET`, `socket hang up` — in
  `error.cause`. `ClassifyError` only read the top-level message, so that string matched no
  pattern, fell through to `UNKNOWN_ERROR`/`Critical`, and was therefore **not retryable**: a
  routine network blip ended the object's fetch loop, and the sync stopped early while reporting
  success on a partial pull. Measured on a long-running production sync, this fired every 30-60
  minutes and was indistinguishable from a completed run.

  `ClassifyError` now flattens the error's message plus every `cause` in the chain (depth-capped,
  so a cyclic chain cannot hang it) along with any `code`/`errno` found along the way, and checks
  an explicit list of transport-level signals FIRST — because a request that never reached a server
  carries no verdict, and must not be shadowed by a deterministic-looking keyword appearing deeper
  in the chain. Those classify as `NETWORK_TIMEOUT`/`Warning`, which the existing retry path
  already honors.

  Deliberately an explicit signal list rather than a loose substring: the neighbouring
  `DATABASE_ERROR` branch previously had to be narrowed for exactly that reason, and
  deterministic errors (duplicate key, FK violation, write-verification) must keep classifying as
  before.

- d40251e: Discovery samples are now bounded and observable:
  - **The base sampler enforces its own deadline between pages.** The deadline was handed to the connector so it could bound its internal fan-out, but a connector that ignores the marker (every connector predating it) keeps returning `HasMore=true` — and nothing above it enforced the budget at all, so an object one page short of its sample target was asked again forever. The sampler now stops at the deadline between pages, keeping everything collected so far. Legacy callers with no deadline are unchanged.
  - **A discovery watchdog names what is in flight.** From outside the process, a hung sample and a busy one were identical — nothing logged between start and end. While samples run, a ticker (default 15s, `MJ_INTEGRATION_DISCOVERY_WATCHDOG_MS`, `0` disables) names every object still in flight with its age, stage, pages, records, and time to deadline; silence now means the process is gone. The timer is unref'd and exists only while samples are in flight.
  - **Entry/exit lines with a budget marker.** `DiscoverFieldsViaFetch` logs what it set out to do and what it cost, and flags an object that consumed ≥90% of its time budget — separating "slow source" from "this object can never satisfy its stop condition".

- 29187f8: An explicit MAX width (`-1`) survives discovery instead of being silently narrowed.

  `-1` is the unbounded convention both dialects already speak — `sqlServerDialect` renders `len === -1` as `NVARCHAR(MAX)` and `postgresqlDialect` as `TEXT`. So it is the WIDEST width available, but two places ranked it as the narrowest:
  - `decideLengthOverlay` compared numerically, so `decideLengthOverlay(-1, 4000)` returned `4000` — any sampled width beat MAX. An operator who widened a column to unbounded because real values exceed every bounded width had it narrowed again on the next discovery.
  - `TypeMapper` routed `-1` through the `string` modality, where `resolveStringType`'s `maxLength > 0` test is false and the fallback is `NVARCHAR(255)` — the narrowest possible column for a field explicitly asked to be the widest.

  The consequence is worse than truncation: records too long for the re-narrowed column are **skipped whole**, so the data simply stops arriving with no error on the row.

  `decideLengthOverlay` now treats `-1` as the widest on both sides — a persisted MAX is never narrowed, and a source that reports unbounded upgrades a finite persisted width, consistent with the existing grow-only rule. `TypeMapper` resolves an unbounded width through the `text` modality, which each dialect already maps to its own unbounded type. A primary key is clamped to the dialect's key ceiling instead, since MAX is not indexable — a special case rather than a comparison, because `Math.min` would return `-1` here.

- f2fa6b3: Honour `Retry-After` between fetch attempts, and re-acquire a rate token on each retry.

  A 429 was already retried — `WithRetry` wraps `FetchChanges` and `IsRetryableError` admits `RATE_LIMIT_EXCEEDED` — but two things around that retry made the adaptation ineffective:
  - **The wait ignored what the source said.** `computeDelay` is pure exponential backoff plus jitter. The `Retry-After` a connector can already parse was consumed only by `RateLimiter.ReportThrottle`, which is called from the `catch` — after every attempt is exhausted. A source replying "expected available in 60 seconds" was retried on a ~1s/2s ladder regardless.
  - **Retries bypassed the limiter.** The rate token is acquired once, _before_ `WithRetry`, and never between attempts. So even once the bucket was frozen by a throttle report, the retries sailed straight past it.

  Net effect: a throttled object burned its attempts in a few seconds and ended with zero records, while every other object fetching concurrently kept hammering the source, because the shared bucket was never frozen in time to matter.

  `WithRetry` now takes two optional hooks, both no-ops for existing callers. `DelayForError` may replace the computed backoff with a source-directed wait — returning null or undefined keeps today's backoff, so a connector that cannot parse `Retry-After` is unaffected. `BeforeRetry` is awaited after the wait and before the next attempt, which is where the fetch path re-acquires its rate token, so a retry passes through the same gate the first attempt did and actually waits out the freeze.

- e7b4833: Index integration-object fields, and memoise the per-record field view.

  `GetIntegrationObjectFields(objectID)` was `this._integrationObjectFields.filter(f => UUIDsEqual(f.IntegrationObjectID, objectID))` — a full scan of every `IntegrationObjectField` in the process, on a path that runs **per record**: a connector's `RawToExternalRecord`/`TransformRecord` resolves an object's fields for every record it transforms. On a catalog of 364 objects, that scan plus the generated `IntegrationObjectID` getter it invokes per element measured **~46% of process CPU** in a live profile.

  It is now backed by a lazily-built `objectID → fields` index, keyed on the **identity** of `_integrationObjectFields`. The engine replaces that array wholesale on load/refresh (and `SeedForTesting` replaces it directly), so a new array is a new index automatically — there is no invalidation hook to forget. Keys are normalised the same way `UUIDsEqual` compares, so SQL Server's uppercase and PostgreSQL's lowercase land on the same bucket, and the `objectID == null` case keeps the original both-null-matches semantics via the unindexed path rather than inventing a magic key. Callers still receive a fresh array per call, so sorting or splicing the result behaves exactly as before.

  Also adds `RefreshCatalog()`, which re-reads **only** the `IntegrationObject`/`IntegrationObjectField` datasets straight from the database. `RefreshItem` will not do: it reloads through the local dataset cache, which is the very thing that goes stale when the catalog is edited by direct SQL, a sproc-based sync push, or another process — `BaseEngine`'s auto-refresh only observes in-process `BaseEntity` saves. Replacing the arrays is also what invalidates the memoised views, since both the field index and the connectors' `GetCachedFields` memo key on array identity.

- 9cce262: Refuse to write a record that has no value for its soft primary key.

  `CreateRecord` treated a missing mapped key as proof of a new row. That holds for a destination whose key is _generated_ — identity column, server-assigned UUID — because those rows are matched by record map rather than by key value. It does not hold for a **soft** primary key, which is the external system's own identifier stored as ordinary data: `DDLGenerator` deliberately emits it with no `PRIMARY KEY` and no `UNIQUE` constraint, since a unique constraint would reject legitimate rows. Nothing at the database level rejects a NULL key.

  A row written without its key can never be matched again. The next sync's existence check misses it and inserts another copy, and the pass after that inserts another. Every business column is populated and only the key column is empty, so nothing looks wrong from the outside — the failure is silent and compounding.

  The engine now refuses such a record before the insert/update decision, scoped to `IsSoftPrimaryKey` so generated-key destinations are entirely unaffected. The refusal is reported as `KEYLESS_RECORD_REFUSED` on the run's event stream (and to the console even without a logger — silence is the failure mode being fixed), names the entity and the key columns, and points at the two places the cause actually lives: the field map, and whether discovery resolved the object's primary key. It returns `'skipped'` rather than throwing, so one misconfigured object is counted instead of taking down the run.

  Any connector that returns an empty key reproduces this — a discovery that never resolved a PK, a field map missing the key column, a source that stops returning its id field — so the guard is the invariant that makes the whole class impossible to write.

  The refusal names the key columns that were actually absent rather than every soft column on the entity: `mappedPK == null` means some part of a composite key was empty, not all of it, and naming a populated column sends the operator to a field map that is working.

- 0aa2b91: Reactivating a connection no longer blocks on a live schema introspect, and stops reporting a failed refresh as a clean zero-count one.

  `IntegrationReactivateConnection` was the last schema-refresh path still awaiting the pipeline inline. Its two sibling mutations already gained `awaitSchemaRefresh` plus a detached launch; reactivate never did, and kept a hand-rolled copy of the message the shared builders exist to fix.
  - **Reactivation no longer scans the source.** `runSchemaRefresh` now defaults to **false**: resuming a connection and rescanning its schema are separate decisions that this mutation used to fuse. A one-click resume would spend minutes of a vendor's rate budget on an introspect nobody asked for, and the catalog is usually exactly as current as it was when the connection was paused. `IntegrationRefreshConnectorSchema` remains the operation for "rescan now"; pass `runSchemaRefresh: true` to get both. **This changes what an existing caller gets by default** — a client that passes only `companyIntegrationID` will now reactivate without a refresh.
  - **When a refresh IS requested, it is detached by default.** Reactivation is durably committed before the refresh begins — the mutation returns as soon as the connection is actually active, naming the run to tail. Holding the response open for the minutes a live introspect takes cannot make the reactivation more true, and a load balancer that terminates a held request at a fixed ceiling turns a succeeded operation into a reported failure with no run ID to check. Create and Update keep blocking by default, because there the caller is sitting on a wizard form and the counts are the answer they asked for. `awaitSchemaRefresh: true` restores blocking here.
  - **Failed refreshes say so.** The inline path formatted its counts unconditionally, and a pipeline that fails returns rather than throws with every count at zero — so a refresh that died at the credential check reported "0 created, 0 updated, 0 PK-unresolved", indistinguishable from a source with nothing new. Reactivate now goes through the same `describeFinishedRefresh` the other two use, so a failure is named as one.

  Also surfaces apply-time warnings for declared integration rows an apply silently leaves out: an `IntegrationObject`/`IntegrationObjectField` that a rediscovery or a schema-limit breach set to `Disabled` is excluded from the source schema the apply materializes, so the table appears without the column — or a requested object is not created at all — and nothing in the output said why.

- 74e161d: One covering index for every record-map lookup, and a per-record write path that matches the batched one.

  Every access path to `CompanyIntegrationRecordMap` resolves a row by `(CompanyIntegrationID, EntityID, ExternalSystemRecordID)` — `RecordMapBatch.readExisting` on the hot path of every sync, `LoadAllRecordMaps` for the orphan sweep, and `SaveRecordMap`'s upsert lookup. The table carried only its two single-column auto-FK indexes, so each read picked one and key-looked-up the rest, once per record per sync on a table holding a row for every record ever synced. A composite with `INCLUDE (EntityRecordID)` serves all three with no key lookup.

  Separately, `SaveRecordMap` now applies the rule `RecordMapBatch.flushChunk` has always applied: when the row already maps this external ID to this MJ record, return without loading or saving. A row pointing at a _different_ MJ record is still loaded and rewritten, and a missing row is still created — only the genuine no-op is skipped.

  Scope note: the apply loop builds a `RecordMapBatch`, so the ordinary incremental path was already filtered and never paid the per-record cost. `SaveRecordMap` is reached from call sites outside the apply loop and as the batch's own per-record fallback when a set-based write fails — which is where it mattered most, since that fallback degraded into two round trips per record.

- d31cba4: A connector can declare a source field excluded from sync.

  There was no way to say "do not sync this field". The nearest lever — deactivating its field map — does not exclude the value, it **reroutes** it: `FieldMappingEngine` captures every unmapped source key into `UnmappedFields`, the writer parks it in `__mj_integration_CustomOverflow`, and the custom-column promoter can later resurrect it as a real column. So the field costs more, not less.

  `SourceFieldInfo.SyncDirective?: 'Sync' | 'Exclude'` closes that. `undefined` means Sync, so connectors that predate this behave exactly as before.
  - **Persisted with no migration.** `IntegrationSchemaSync` writes the directive into `IntegrationObjectField.Configuration`, an existing JSON column. Overlay semantics match every other attribute — a stated directive wins, a silent connector preserves what is stored — so an operator-set directive survives connectors that never heard of the feature.
  - **Stripped before flatten and before mapping.** An excluded key reaches neither `MappedFields`, nor `UnmappedFields` (and so never the overflow column), nor the content hash, whose basis is `MappedFields`. An excluded field therefore stops influencing change detection entirely, rather than quietly forcing rewrites. The no-exclusions path allocates nothing.
  - **Visible in the run log.** The engine resolves the exclusion set once per entity map and emits `sync.entity-map.exclusions` naming what was withheld.

  Existing columns are untouched: exclusion stops fetching into them, and dropping a column stays an operator decision.

- ec71199: Mid-run watermark durability floor — the watermark twin of the keyset checkpoint. A watermark-based connector had no durable position at all until its run ended: a SIGKILL / OOM / container recycle mid-object threw away hours of applied batches, and the next run re-fetched the entire window from the last completed run's watermark. The 25-batch checkpoint now also persists the max watermark seen (`currentWatermark` only advances at the end of a fully-applied batch, so the floor can never point past an unwritten record). The floor is gated on no page-skip gap having occurred — a skipped page can hold records behind the max watermark seen, i.e. a hole behind the floor — and a floor already written is retracted to the pre-run value the moment the first gap appears, restoring the exact hold semantics the post-loop save has always had. Keyset connectors (their position is the seek key) and partition-reconcile maps (their watermark row stores the rollup snapshot) are excluded. `WatermarkService.RestoreValue` is new, accepting null because the prior state may be "no watermark yet".
- c4e98ce: Enforce within-batch ExternalID identity before mapping.

  ExternalID is the identity the record map keys on, so two records in one batch carrying the same one
  are two observations of a single source record — never two rows. The write path cannot detect this:
  it decides insert-vs-update by asking whether the identity exists in the DATABASE, and for a
  first-time record neither copy does, so both insert and the pair re-inserts on every later sync. The
  existing fingerprint guard only catches a batch repeated in full (the infinite-loop case), not
  duplicates inside one batch.

  Measured on a live tenant: one object held 54,119 rows for 42,519 distinct keys — 11,632 excess,
  across 11,200 duplicate groups that were byte-identical on every captured column and written within
  the same second, i.e. the source listed the same element twice inside one batch.

  The engine now collapses duplicate identities per batch, keeping the last occurrence (upsert
  semantics: the later entry is the more recent observation), and reports the count as a
  `DUPLICATE_IDENTITIES_IN_BATCH` warning rather than silently — a connector emitting duplicate
  identities is a defect worth fixing at its source. Records with no ExternalID pass through
  untouched, since collapsing those would merge unrelated rows.

- Updated dependencies [e533ce5]
- Updated dependencies [4586215]
- Updated dependencies [e2ad3c0]
- Updated dependencies [a5f92d2]
- Updated dependencies [de6eb14]
- Updated dependencies [1fa6f6b]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [e7b4833]
- Updated dependencies [647bd71]
- Updated dependencies [d90a3ea]
- Updated dependencies [8ad04e8]
- Updated dependencies [53c341c]
- Updated dependencies [0db4f4f]
- Updated dependencies [a1a8989]
- Updated dependencies [d078c54]
  - @memberjunction/core-entities@6.1.0-edge.4
  - @memberjunction/global@6.1.0-edge.4
  - @memberjunction/core@6.1.0-edge.4
  - @memberjunction/integration-engine-base@6.1.0-edge.4
  - @memberjunction/integration-pk-classifier@6.1.0-edge.4
  - @memberjunction/integration-progress-artifacts@6.1.0-edge.4

## 6.1.0-edge.3

### Minor Changes

- 711c208: Durable sync runs: lease/fence run ownership, DB-backed cancellation and progress, and an opt-in worker mode.

  A sync run is now owned by exactly one process for the life of its lease. `MJ: RSU Pending Work` records the queue, and each run carries an owner token, lease expiry, heartbeat, and fence token, so a stalled or killed process releases its work instead of stranding it, and a resumed process cannot write through a newer owner's fence. Cancellation and progress move through the database rather than in-process state, so either is observable and actionable from any process. The engine no longer shares a single provider across concurrent runs — each run carries its own through an `AsyncLocalStorage` context — and run history is pruned to `MJ_INTEGRATION_MAX_RUNS_PER_CI`.

  RSU post-restart work moves the same way: `RuntimeSchemaManager` now registers it as `MJ: RSU Pending Work` rows instead of `.rsu_pending` files that were deleted as they were read, so a crash mid-consumption leaves visible, resumable work rather than losing it silently. Registration failures are reported on the pipeline result — a migration whose post-restart work never persisted no longer reports success, since the restart discards that work.

  **Additive on the public API.** Reading progress and requesting cancellation now hit the database, which cannot be done from a synchronous method, so they ship under new names: `IntegrationEngine.GetSyncProgressAsync()` and `IntegrationEngine.CancelSyncAsync()`. The three published statics they supersede — `GetSyncProgress`, `CancelSync`, `GetAllSyncProgress` — keep their exact original signatures so a consumer taking this minor upgrade still compiles. They are marked `@deprecated` and are no longer functional, because the in-process map they read no longer exists; each logs once naming its replacement, and each returns the value that previously meant "nothing to report" (`undefined`, `false`, empty map) rather than pretending to have succeeded.

  `RuntimeSchemaManager`'s pending-work entry points follow the same rule, since it too is exported from a published package. `ReadAndClearPendingWork()` keeps its zero-argument signature, warns once, and returns an empty array. `WritePendingWork(data)` keeps compiling — its new `contextUser` parameter is optional — but the one-argument form throws rather than returning a fabricated ID, because a durability queue that silently discards work is worse than one that fails loudly. Both replacements, `ReadPendingWork()` and `WritePendingWork(data, contextUser)`, are named in the messages.

  **One caveat on "additive", for TypeScript consumers.** The paragraph above concerns the deprecated statics. The `Status` value list itself is a different matter: it widens from five values to seven (`Queued`, `Cancelled`), and CodeGen turns a CHECK constraint into a literal union. Widening a union a consumer _reads_ is source-breaking in two patterns — assigning `run.Status` into a narrower hand-written type, and an exhaustive `switch` with no `default` and a declared return type. That is not hypothetical: the Integration dashboard in this repo carried two hand-copied `Status` unions and both had already fallen behind `Queued`. Consumers on those patterns will need one edit; the fix in both cases is to derive the type from the entity (`MJCompanyIntegrationRunEntity['Status']`) rather than restate it, which is what this PR does to the dashboard.

  **Two behaviour changes that are not compile breaks but are observable.** A cancelled run now reports `Cancelled` rather than `Failed`, so anything keyed on `Status='Failed'` — external dashboards, alerts, error-rate SLOs — will report fewer errors than before. And cancellation is now resumable, so "cancel, then re-run to re-pull" no longer re-fetches the window before the cancel point; that needs an explicit full sync.

  **`Cancelled` is now a run status.** `CK_CompanyIntegrationRun_Status` gains it alongside `Queued`, so a deliberately-stopped run records itself instead of being finalized as `Failed` with an explanatory `ErrorLog` — which meant every health, cadence, and error-rate consumer booked operator cancellations as errors unless it string-matched that text. `RunOwnershipService.Release` now takes a `TerminalRunStatus` (`Extract`-ed from the entity's own union, so the terminal subset can never drift from the CHECK constraint), and the Integration dashboard's status colours, icons, activity filter and KPIs handle both new values — its two hand-copied status unions are replaced with indexed access to the entity, which is also how they had already fallen behind `Queued`.

  **A cancelled sync no longer repeats its work on resume.** Stopping mid-fetch logged `— saving watermark`, but only keyset connectors actually persisted a position; a watermark-based connector saved nothing, so the next incremental re-fetched everything back to the last clean run. Measured on a 2,000-record source cancelled at 1,400: the following incremental processed 1,750 records (resuming from 250) where it now processes 600. The max watermark seen is persisted whenever whole batches completed and no page was skipped — never wall-clock `now`, since partial coverage must not advance past the point actually reached, and never when a page was skipped, because that leaves a hole behind the watermark.

  **Sync options survive a process death.** The run row now records its options (the shape `EnqueueSync` already wrote), and `ResumeOrphanedSyncs` reads them back, so an adopted run finishes what was asked for. Previously the resume rebuilt config from the `CompanyIntegration` alone: a `FullSync` that lost its owner resumed as an _incremental_, re-fetched nothing, and reported `Success` — the opposite of why a full sync is requested. The resumed run also reports its real trigger type rather than a hardcoded `Scheduled`.

  The worker's startup line moves from verbose-only to standard log level. `Stop()` already logged at standard level, so logs showed a worker stopping that never started, and there was no way to confirm from logs that a process was in worker mode.

- 9cd81ca: Integration apply path: stop record-map write amplification, surface pagination violations, and stop blocking the connection wizard on a schema refresh.

  `MJ: Company Integration Record Maps` is the highest-volume table the sync path writes — one row per external record ever mapped, re-touched every sync — and unlike its run-log siblings it still shipped with `TrackRecordChanges = 1`, so every mapping upsert also wrote a `RecordChange` row and doubled a sync's write volume. Nothing reads that history: the mapping row is the current state, and operators audit a sync through the per-run artifact stream. Change tracking is now off for that entity; existing history rows are left in place. Separately, a connector returning an oversized batch (a pagination-contract violation) is now reported rather than absorbed silently, and `IntegrationUpdateConnection` can launch its schema refresh without waiting on it.

  `MJCompanyIntegrationEntityServer` gains `SuppressActivationSchemaRefresh`, a transient opt-out that stops the activation (`IsActive` false→true) schema refresh from running inside `Save()` when the caller is going to run it itself. `IntegrationCreateConnection` sets it for `awaitSchemaRefresh: false`, which makes that flag actually non-blocking on create — previously the Save-side refresh ran first and awaited, so the mutation paid a full live introspect regardless — and moves the introspect after the connection test, so a connection rejected by that test is rolled back without having written IntegrationObject rows. Default false, so every other activation path is unchanged.

  `IntegrationConnectorCreationPipeline.Run()` now honours a caller-supplied `RunID` even when it coalesces onto an already-running or just-completed run for the same CompanyIntegration. Previously the supplied ID was silently discarded, so a caller that had already handed it to a client as "the run to tail" left that client polling a run directory that was never created — `IntegrationTailRunEvents` answering "Run not found" forever, which is indistinguishable from "hasn't started yet". A coalesced call now publishes a terminal alias run under the requested ID that mirrors the served run's outcome and names it, so the ID is always tailable.

### Patch Changes

- 2003cd3: Make the `FetchChanges` per-page timeout configurable instead of a hard-coded 30s.

  `IntegrationEngine` previously wrapped every `FetchChanges` call in `DEFAULT_OPERATION_TIMEOUTS.FetchChangesMs` (30s) with no way to change it. That punished the connectors that need it most: a connector that fans out one request per parent record does `BatchSize` requests inside a single `FetchChanges` call, so its page time scales with batch size and with however much concurrency the adaptive controller currently allows. Once a page exceeded 30s the timeout fired and `WithRetry` re-ran the _same_ page, paying the full cost again, until the retry budget was spent and the object ended with an incomplete result set.

  Two new resolution sources, checked before the framework default:
  - `CompanyIntegration.Configuration` → `{"fetchTimeoutMs": 120000}` — per-deployment, no code change. Settable and readable as a typed `FetchTimeoutMs` field on the `IntegrationSetSyncConfig` / `IntegrationGetSyncConfig` GraphQL surface, alongside the concurrency, rate-limit and discovery-budget knobs it sits with in that JSON.
  - `BaseIntegrationConnector.FetchChangesTimeoutMs` — a connector declares its own default (`null` keeps the framework's 30s).

  Precedence, highest first: `Configuration.fetchTimeoutMs` → `connector.FetchChangesTimeoutMs` → `DEFAULT_OPERATION_TIMEOUTS.FetchChangesMs`. **Both** override sources go through the same guard: non-numeric, non-finite and non-positive values are rejected and fall through to the next source. That matters for the connector source in particular — its declared type is `number | null`, so `0`, a negative, or the `NaN` you get from `Number(process.env.UNSET)` are all type-legal, and `setTimeout` coerces every one of them to ~1ms rather than erroring, which would silently time out every page. Resolution happens once per entity map.

  Fully backward compatible — with neither source set, behavior is byte-identical to before. `FetchChangesTimeoutMs` is additive to the `BaseIntegrationConnector` public surface, and `patch` is still the right level: every MJ package shares one `fixed` group, so `minor` is reserved for branches that change the database (a migration, or `metadata/**` that becomes one at release). This branch changes neither.

  Separately, an **unskippable fetch failure no longer completes silently.** When a persistent error hits a page the engine cannot page past (cursor paging, or the page-skip budget spent), the object stops with an incomplete result set — and previously reported nothing, so an object whose very first page failed was indistinguishable from a clean "nothing changed" run. It now emits a structured `FETCH_ABORTED_INCOMPLETE` warning on the run-event stream **and** records a `Warning`-severity entry in `CompanyIntegrationRun.ErrorLog`, so the condition survives in queryable run history rather than only in a pod-local artifact. The run's `Status` is deliberately unchanged (`Success` unless a record actually errored): the watermark is held, so the unfetched window is retried next run — this is a warning, not a failed run.

- bb79505: Tell a connector when it is being sampled, so a discovery sample cannot silently become an exhaustive walk.

  Discovery needs a corpus, not a corpus of everything: ~50 records is enough to infer columns, types, string widths and a provable primary key. `DiscoverFieldsViaFetch` already knows that and already computes a budget — but it hands that budget to the code CONSUMING the record stream, and the consumer only regains control BETWEEN `FetchChanges` calls. Nothing was ever passed to the connector, and `FetchContext` had no field for it, so a connector could not honour a budget even if it wanted to. It had no way to know it was being sampled rather than synced.

  That is survivable while one `FetchChanges` is one HTTP page — the consumer stops after 50 records and the gap never shows. It is not survivable for a parent-scoped object, where a single call fans out internally into one request per parent: control does not come back until every parent has been walked, so there is nothing for the consumer to interrupt. Observed live 2026-08-12: a Totara discovery spent 28 minutes inside one `FetchChanges`, walked every parent, and returned `rows=0` — half an hour of correct, pointless work to collect a sample it could never have found there.

  `FetchContext` gains three optional fields, set by `DiscoverySampleRecordStream`:
  - `IsDiscoverySample` — this call exists to characterise the shape of the data, not to move it.
  - `SampleTargetRecords` — stop once this many records have been collected.
  - `DeadlineMs` — epoch ms after which the connector should stop and return what it has.

  `SampleTargetRecords` is deliberately the primary stop and `DeadlineMs` only the backstop. A child object yields records only through its parents, so capping the number of parents visited would be wrong — if the first three courses have no enrolments you genuinely must keep walking to find fifty rows. Counting records stops the walk the moment it has enough, at whatever parent that happens to be; the deadline exists for the other case, parents that will never yield anything, where no record count is ever reached and only the clock can end it.

  No behaviour change on its own: every field is optional and a connector that ignores them behaves exactly as before. `DiscoverySampleRecordStream` gains an optional trailing `deadlineMs` parameter, so existing overrides keep compiling unchanged.

- 52490a7: Discovery now honours the `discoveryMaxRecords` setting it already exposed.

  `DiscoverFieldsViaFetch` resolves three budgets from per-connection Configuration, falling back to env then a default. Two of them read Configuration. `maxRecords` did not — the read was simply absent from the line:

  ```ts
  timeBudgetMs = opts ?? cfgInt(cfg.discoveryTimeBudgetMs) ?? env ?? default   // wired
  batchSize    = opts ?? cfgInt(cfg.discoveryBatchSize)    ?? env ?? default   // wired
  maxRecords   = opts ??              (nothing)            ?? env ?? default   // not wired
  ```

  Everything around it worked: `discoveryMaxRecords` is declared in the config type, documented in the comment directly above as a per-connection knob, accepted and persisted by `IntegrationSetSyncConfig`, returned by `IntegrationGetSyncConfig`, and surfaced in the product as a "Max records" settings field. The value saved and was read back correctly — nothing ever used it.

  The effect was that the one discovery budget an operator actually wants to lower for a slow source was the only one that could not be changed without an app setting and a process restart, while its two siblings were settable from the UI.

  Precedence now matches the other two: explicit opts > per-connection Configuration > operator env > default. No default changed.

- 5b30129: Stop one hung discovery from making a connector permanently unrefreshable.

  `Run()` coalesces concurrent callers for the same CompanyIntegration onto a single promise, and removes the map entry in a `finally` — which only fires when that promise SETTLES. A run that hangs therefore owned its slot forever, and every later refresh took the `if (inFlight) return inFlight` path and attached to a promise that would never resolve. No new run started, no `run.start` was emitted, nothing reached the workspace log: from the outside the request simply vanished.

  That is the whole explanation for behaviour that read as random for two days. A fresh process discovers in ~4 minutes; one hang poisons the slot; every attempt after it hangs; restarting the workspace clears the in-memory map and it appears fixed — until the next hang. Observed live 2026-08-12: a run frozen at `EventCount 5` with healthy runs on either side of it, and a customer pressing Re-check to no effect and no log output.

  Coalescing is correct for concurrent callers, but it is only safe if runs terminate, and nothing guarantees that. The entry now carries its start time and expires after `IN_FLIGHT_MAX_AGE_MS` (20 minutes): past that a caller stops trusting it and runs fresh, logging the discard. This does not stop the stalled work — a promise is not cancellable — it stops one hang from costing every future attempt.

  The `finally` now clears the slot only if it still holds _this_ run's promise, so a run settling after it was evicted cannot drop a newer run's entry.

- d29d6b9: Stop retrying the engine's own `FetchChanges` timeout — it multiplied load on sources that were already too slow.

  `WithTimeout` is a `Promise.race` with no cancellation: when the budget expires it rejects, but the wrapped operation **keeps running**. `ClassifyError` maps the timeout to `NETWORK_TIMEOUT` and `IsRetryableError` treats that as transient, so the fetch path retried it — up to `MaxAttempts: 3`.

  For a connector that fans out one request per parent record inside a single `FetchChanges` call, that meant attempt 1 timed out with its requests still in flight, ~1s later attempt 2 issued a _second_ full page of vendor requests overlapping the first, and ~2s later a third overlapped both. Up to **3× the concurrent load on a source that could not finish the work once** — a reliable way to earn a genuine 429, which _does_ back the adaptive limiter off. And the retry could never have succeeded on its merits: the same work under the same budget exceeds it again.

  `WithTimeout` now rejects with a new exported `OperationTimeoutError` (same message text, so `ClassifyError`, logging and the run-event stream are unchanged), and the fetch retry predicate excludes it by `instanceof`. The exclusion is deliberately identity-based rather than dropping `NETWORK_TIMEOUT` from `IsRetryableError`: `ClassifyError` folds `econnreset` in under that same code, and a reset socket genuinely is worth retrying. A vendor's own "gateway timeout" also stays retryable — only a budget _this engine_ set is treated as terminal.

  A page that exceeds its budget now fails once and lets the object end incomplete, which surfaces as the `FETCH_ABORTED_INCOMPLETE` run-event warning rather than after three full-cost attempts. Deployments that need a longer budget raise `Configuration.fetchTimeoutMs` or the connector's `FetchChangesTimeoutMs`, which is what those knobs are for.

  Also corrects a comment on `BaseIntegrationConnector.FetchChangesTimeoutMs` that described a timeout→concurrency-cut spiral. Only `RATE_LIMIT_EXCEEDED` feeds the adaptive limiter; a timeout never cut concurrency directly.

- af4bd79: Report a sub-minute connector-run deadline in seconds rather than rounding to
  minutes, and add the first test coverage for `RunDeadlineMs`.

  `RunDeadlineMs` is a public option and a caller may pass seconds, where rounding
  produced "the run deadline of 0min" — which reads as a pipeline bug rather than
  the limit the caller asked for. The 45min default is unaffected.

  The three new tests pin what a live run against a real database proved: a stage
  that never returns is failed _and_ writes `result.json` (the point of the
  deadline, since a run is reported in-flight precisely when that file is absent),
  the label renders in seconds, and `0` means "no deadline" rather than "already
  expired".

- f315e44: Give the connector-creation pipeline a whole-run deadline, so a hung stage fails instead of running forever.

  Every other budget in this system bounds something _inside_ a stage, and none of them can preempt an `await` that never settles. A connector's `outOfTime()` is only checked between requests; an HTTP abort signal governs only its own request; the discovery sample budget is spent by the code reading the stream. There is always one more layer able to stall — and when one does, the pipeline waits on it forever.

  Forever is literal. `complete()` and `fail()` are the only writers of `result.json`, and both sit inside the try/catch around the stages, so a stage that never returns reaches neither. Since `isInFlight` is computed as "result.json is absent", the run then reports itself running for the rest of time: no client can learn otherwise, no retry clears it, and the customer is left with a spinner over work that stopped being observable.

  Observed live 2026-08-12, three times on one connector — ConnectionTest completing in ~1s, Introspect starting, and the event stream flat for ten minutes and counting, against a reference run that finished the entire pipeline in 3m53s.

  Stages are now raced against `RunDeadlineMs` (default 45 minutes; 0 disables). This does **not** stop the stalled work — a promise is not cancellable, so it keeps running until the process ends — it stops _waiting_ on it. The run fails honestly, writes its artifact, and becomes retryable. A reported failure you can act on beats silence you cannot.

  The default is deliberately far above any healthy run, so it only ever fires on work that has genuinely stopped rather than work that is merely large.

- Updated dependencies [834f8d7]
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
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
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
- Updated dependencies [b46330e]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [53d256f]
- Updated dependencies [f5ec13b]
- Updated dependencies [ca3657d]
- Updated dependencies [1bd9674]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
  - @memberjunction/global@6.1.0-edge.3
  - @memberjunction/core@6.1.0-edge.3
  - @memberjunction/core-entities@6.1.0-edge.3
  - @memberjunction/integration-engine-base@6.1.0-edge.3
  - @memberjunction/integration-pk-classifier@6.1.0-edge.3
  - @memberjunction/integration-progress-artifacts@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- de343b5: Stop error diagnostics from carrying credentials into the log.

  **GraphQL transport.** `graphql-request`'s `ClientError` serialises the originating request — variables included — into its own `message` at construction, and V8 then embeds that message in `stack`. A mutation carrying a secret therefore holds it in three places on the error at once, and `ExecuteGQL` logged the object directly before calling `LogError(e)`, which stringifies it and re-emits the same payload. Redacting `request.variables` on a copy reaches none of that; spreading the error to redact it also drops `message` and `stack`, since both are non-enumerable on `Error`.

  New `SanitizeGraphQLError` builds a fresh diagnostic object from an allowlist of safe fields instead — re-deriving the message from `response.errors[0]` and stripping the header line off `stack` — so a change to the upstream error shape cannot silently widen what is logged. Response status, GraphQL errors, error code, query text and stack frames are all preserved; only values are withheld, and the log gains the variables' _shape_ (key names and value types, never values) so a redacted failure stays diagnosable. The caught error is never mutated, so JWT-expiry handling and every caller of the rethrown error are unaffected.

  `GraphQLProviderConfigData.LogVariableValues` (default `false`) opts in to logging values during development, mirroring the server's existing `loggingSettings.graphql.logVariables` tier.

  **OAuth2 token endpoints.** A token endpoint is the one call where a credential arrives in a response _body_. Five sites echoed that body into an `Error` message: the Integration and Actions OAuth2 managers, the MCP client's `TokenManager` and `ClientRegistration`, and the SharePoint storage driver's token refresh. RFC 6749 §5.2 says an error response carries no token, which makes this look safe — but token endpoints routinely echo the failing request back, and that request carries `client_secret` and the refresh token. The Integration site was reached on HTTP 200 as well, whenever the token sat somewhere its parser did not look, in which case the echoed body _was_ the access token.

  New `describeTokenEndpointFailure` in `@memberjunction/global`, shared by all five, surfaces only `error` and `error_description` and withholds everything else, including bodies that fail to parse.

  No API removals and no behaviour change for callers: the only observable differences are the contents of log lines and the text of token-endpoint error messages.

- Updated dependencies [255d506]
- Updated dependencies [080f4cd]
- Updated dependencies [8288711]
- Updated dependencies [48ff99f]
- Updated dependencies [fccd0b2]
- Updated dependencies [0967ba7]
- Updated dependencies [de343b5]
- Updated dependencies [15319b4]
- Updated dependencies [ca4feb4]
- Updated dependencies [1c0d586]
  - @memberjunction/core-entities@6.1.0-edge.2
  - @memberjunction/global@6.1.0-edge.2
  - @memberjunction/core@6.1.0-edge.2
  - @memberjunction/integration-engine-base@6.1.0-edge.2
  - @memberjunction/integration-pk-classifier@6.1.0-edge.2
  - @memberjunction/integration-progress-artifacts@6.1.0-edge.2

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
  - @memberjunction/core@6.1.0-edge.1
  - @memberjunction/core-entities@6.1.0-edge.1
  - @memberjunction/integration-engine-base@6.1.0-edge.1
  - @memberjunction/integration-pk-classifier@6.1.0-edge.1
  - @memberjunction/integration-progress-artifacts@6.1.0-edge.1
  - @memberjunction/global@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- Updated dependencies [2412415]
- Updated dependencies [9699d0e]
- Updated dependencies [052b4c7]
- Updated dependencies [9a905e8]
- Updated dependencies [841e6ea]
- Updated dependencies [1d88e00]
- Updated dependencies [27e4d09]
  - @memberjunction/core-entities@6.1.0-edge.0
  - @memberjunction/core@6.1.0-edge.0
  - @memberjunction/integration-engine-base@6.1.0-edge.0
  - @memberjunction/integration-pk-classifier@6.1.0-edge.0
  - @memberjunction/integration-progress-artifacts@6.1.0-edge.0
  - @memberjunction/global@6.1.0-edge.0

## 6.0.0

### Patch Changes

- Updated dependencies [a2670a9]
  - @memberjunction/core@6.0.0
  - @memberjunction/integration-engine-base@6.0.0
  - @memberjunction/integration-pk-classifier@6.0.0
  - @memberjunction/core-entities@6.0.0
  - @memberjunction/integration-progress-artifacts@6.0.0
  - @memberjunction/global@6.0.0

## 5.51.0

### Patch Changes

- Updated dependencies [a8fc549]
  - @memberjunction/core@5.51.0
  - @memberjunction/integration-engine-base@5.51.0
  - @memberjunction/integration-pk-classifier@5.51.0
  - @memberjunction/core-entities@5.51.0
  - @memberjunction/integration-progress-artifacts@5.51.0
  - @memberjunction/global@5.51.0

## 5.50.0

### Patch Changes

- 1e0008f: fix(integration): apply-phase correctness — identity, completeness, and record-map durability

  Defects in the sync apply phase, all of which corrupt data rather than fail loudly.
  - **Content-unchanged records skipped their tombstone repair.** A record marked deleted in MJ but alive again externally hashes identical on every subsequent sync, so it never reached the sync-state repair and stayed tombstoned permanently. The early return now runs the repair before returning.
  - **Record-map loads stopped at the entity row cap.** `RunView` without `MaxRows` is not unbounded — it falls back to `UserViewMaxRows` (1000 by default). The orphan sweep silently stopped cleaning past row 1000, and worse, the full-push path read a missing mapping as "never pushed" and re-created records that already existed in the external system. `LoadAllRecordMaps` now walks the map with `AfterKey` keyset paging ordered by `ID` with `IgnoreMaxRows`, bounded by a `MAX_PAGES` backstop, and reports a `Complete` flag; callers that did not get the whole map refuse to act on it rather than acting on a partial one. Keyset rather than `StartRow` because OFFSET paging skips rows on PostgreSQL, where `gen_random_uuid()` primary keys are random rather than monotonic and concurrent inserts can land before the cursor.
  - **Identity was decided by two competing rules.** The entity primary key (soft PKs included) is now the single definition of record identity for both matching and saving. `IsKeyField` remains a fallback lookup for records whose mapped data does not carry the PK, and is no longer AND-ed on as an additional constraint when a complete PK is present.
  - **Record-map writes were three round trips per record on the hot path** — a lookup, a load, and a save, paid for every record the sync touched including the ones it decided not to change. The new `RecordMapBatch` resolves a whole chunk against the database in one `RunView` and then writes only the rows that are actually new or actually point somewhere different, so an incremental sync where mappings are stable costs one read and zero writes per chunk. Writes go through the provider's entity layer (`GetEntityObject` + `Save()`), not hand-written SQL, so they are dialect-agnostic by construction and still get field validation, timestamps, Record Changes and — the one that bites silently — the save event that invalidates `LocalCacheManager`. Per-row error attribution is structural rather than reconstructed: each mapping is its own `Save()` returning its own boolean, so a bad row names itself and its chunk-mates are unaffected. `Queue()` deliberately does not auto-flush on a full chunk — it is called from inside the apply pass's batch transaction, where a flush would write map rows that `Discard()` could no longer take back on rollback. The apply loop flushes once per batch, after commit.
  - **Identity lookups were one query per record.** They are now prefetched per field-set group, issued as one `RunViews`. The batched path indexes external IDs both exactly and collation-folded (lowercased, trailing blanks stripped), because the single-query path let SQL Server compare — case-insensitive and trailing-blank-insensitive under a default collation — while pairing rows in JavaScript with `===` would read `AB-100 ` against a stored `ab-100` as unmapped and create a duplicate record. **The fold is applied only on SQL Server**: PostgreSQL's `=` on text is case-sensitive and pads nothing, so folding there would hand back a mapping the database itself did not return and turn a CREATE into an UPDATE of a different row. A folded key that more than one distinct mapping collapses onto is marked ambiguous and deferred to the per-record query rather than guessed at, as is an ID that was never in the batch's `IN (…)` list. Absence is only ever concluded from a read that can prove it.
  - **A non-ASCII external ID was invisible to every record-map lookup on SQL Server.** The lookups embed the external ID as a SQL literal, and a bare `'…'` on SQL Server is a _varchar_ literal: any character outside the database's collation codepage is replaced with `?` before the comparison runs. Under the default `SQL_Latin1_General_CP1_CI_AS`, `ünïcödé-Ω-日本語` reads as `ünïcödé-O-???` and matches the stored (nvarchar) row zero times — so the record looked unmapped and was created a second time in the customer's external system on every sync. The literals are now `N`-prefixed on SQL Server (no prefix on PostgreSQL, whose literals are already Unicode), which also removes the implicit conversion that would otherwise sit on the column. Applied at all three lookup sites — the batched read, the batched read's per-record fallback, and `MatchEngine`'s per-record query — so they cannot disagree about a value.
  - **Batch sizes are configurable and clamped.** `MJ_INTEGRATION_RECORD_MAP_CHUNK_SIZE` (default 500, ceiling 5,000 — a chunk becomes one `IN (…)` list, so the filter text grows linearly with it) and `MJ_INTEGRATION_RECORD_MAP_PAGE_SIZE` (default 10,000, ceiling 50,000). Out-of-range values are clamped with a logged warning rather than accepted.

  Also: a schema pipeline whose migration already committed is never retried, so a retry cannot re-run a committed install step.

- Updated dependencies [938ae80]
- Updated dependencies [623dfc5]
- Updated dependencies [8ce3356]
- Updated dependencies [12691e3]
- Updated dependencies [1afdc40]
- Updated dependencies [ce6374c]
- Updated dependencies [deb02b4]
- Updated dependencies [764d6f6]
- Updated dependencies [0ba33b3]
- Updated dependencies [dd04a24]
  - @memberjunction/core-entities@5.50.0
  - @memberjunction/core@5.50.0
  - @memberjunction/integration-engine-base@5.50.0
  - @memberjunction/integration-pk-classifier@5.50.0
  - @memberjunction/integration-progress-artifacts@5.50.0
  - @memberjunction/global@5.50.0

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

### Patch Changes

- 48fa886: Fix (U1): schema-discovery PK overlay now enforces the rsuplan "either/or" rule — a **declared** primary key wins over a **stream-discovered** one, per rsuplan line 29 ("find a primary key … only for objects where there is no primary key defined").

  Previously `IntegrationSchemaSync.UpsertField` applied `decideBooleanOverlay` to `IsPrimaryKey` per field with no object-level awareness, so a streamed unique column (e.g. HubSpot `hs_object_id`) was **added on top of** the declared PK (`id`), fabricating a composite key. When the added component was nullable/unpopulated, the generated `spCreate` read-back (`SELECT … WHERE a=@a AND b=@b`) could never match (SQL `x = NULL` is never true) → `"no rows returned"` → 0 rows synced.

  The overlay now computes, per object, whether a declared (non-`Discovered`) PK already exists. If it does, discovery may not promote a _different_ field to PK — its uniqueness is still recorded via `IsUniqueKey`. Streaming still runs on every object for column/width/custom-field discovery; only the PK promotion is gated. Connectors whose streamed key equals the declared PK are unaffected.

- 314f667: Stop silently truncating nested-child data in REST integration sync, plus two reliability fixes.
  - **Nested-child completeness** — `DescendTemplateVars` now drains a parent's FULL paginated child collection instead of capping it at `ctx.BatchSize`. The outer batch size bounds how many PARENTS a call processes (resumable via the parent keyset, never mid-child), so applying it to the per-parent child fetch permanently dropped every record past the first batch with no bookmark to ever revisit it. Live-verified: Wild Apricot Donation/Event/Invoice/Payment (single-parent, capped at 200 each) and a Mailchimp list's full 501-member set now land completely.
  - **Write-verification errors** — classify a create that returns no rows (`"no rows returned from SQL"`) as a distinct, non-retryable `WRITE_VERIFICATION_ERROR` instead of the retryable `DATABASE_ERROR` catch-all; retrying an identical write only reproduces the identical miss.
  - **Narrower DATABASE_ERROR match** — the over-broad `"sql"` substring match was routing deterministic failures through retry-with-backoff for no reason; it now keys on real transient signals (deadlock / connection lost).
  - **StartSync run-detection window** — extend the poll for the run record (fast first 2s, longer tail) so a large connector's synchronous setup (e.g. HubSpot's 168 entity maps) isn't misreported as "no run created" while it is genuinely syncing.

- Updated dependencies [463aa51]
- Updated dependencies [c5e4b9e]
- Updated dependencies [4c441dd]
- Updated dependencies [1e5b9b2]
- Updated dependencies [a8cb2b6]
- Updated dependencies [13d9b8e]
- Updated dependencies [505c8b5]
- Updated dependencies [1a15bd2]
- Updated dependencies [85575cf]
- Updated dependencies [9c07270]
- Updated dependencies [e945700]
- Updated dependencies [1475e6c]
- Updated dependencies [6d0ec83]
- Updated dependencies [70c658c]
  - @memberjunction/core@5.49.0
  - @memberjunction/core-entities@5.49.0
  - @memberjunction/global@5.49.0
  - @memberjunction/integration-engine-base@5.49.0
  - @memberjunction/integration-pk-classifier@5.49.0
  - @memberjunction/integration-progress-artifacts@5.49.0

## 5.48.0

### Patch Changes

- Updated dependencies [09e1b4b]
- Updated dependencies [f613d0d]
  - @memberjunction/core@5.48.0
  - @memberjunction/core-entities@5.48.0
  - @memberjunction/integration-engine-base@5.48.0
  - @memberjunction/integration-pk-classifier@5.48.0
  - @memberjunction/integration-progress-artifacts@5.48.0
  - @memberjunction/global@5.48.0

## 5.47.0

### Patch Changes

- Updated dependencies [b216f2b]
  - @memberjunction/core@5.47.0
  - @memberjunction/integration-engine-base@5.47.0
  - @memberjunction/integration-pk-classifier@5.47.0
  - @memberjunction/core-entities@5.47.0
  - @memberjunction/integration-progress-artifacts@5.47.0
  - @memberjunction/global@5.47.0

## 5.46.0

### Patch Changes

- Updated dependencies [d526470]
- Updated dependencies [84fa44c]
- Updated dependencies [33741fc]
- Updated dependencies [ef3e802]
  - @memberjunction/core@5.46.0
  - @memberjunction/core-entities@5.46.0
  - @memberjunction/integration-engine-base@5.46.0
  - @memberjunction/integration-pk-classifier@5.46.0
  - @memberjunction/integration-progress-artifacts@5.46.0
  - @memberjunction/global@5.46.0

## 5.45.1

### Patch Changes

- @memberjunction/integration-engine-base@5.45.1
- @memberjunction/integration-pk-classifier@5.45.1
- @memberjunction/integration-progress-artifacts@5.45.1
- @memberjunction/core@5.45.1
- @memberjunction/core-entities@5.45.1
- @memberjunction/global@5.45.1

## 5.45.0

### Minor Changes

- 81a8aa2: Custom-column promotion gate (U3) + opt-in reclaim planner (U7) — two pure decision functions in `CustomColumnPromotion.ts`; the engine PLANS, the consumer executes.

  **U3 — hold promotion until a full sync (`planPromotions` + `PromotionPlanOptions.LockUntilFullSync`).** After a rediscovery, an _incremental_ sync only re-syncs changed rows, so unchanged rows still carry now-vanished keys in their overflow JSON — a coverage scan over that stale mix could **phantom-promote** a column the source already dropped. A full sync evicts every stale key per-row (`reconcileOverflowValue`, shipped in the schema-fidelity change), making the scan trustworthy. When `LockUntilFullSync` is set, `planPromotions` plans **nothing** — the engine's half of "lock column-application until the sync after a schema change." The engine supplies the lever; the consumer owns the state (it knows when a full sync completed) and pulls it. Default (undefined/false) = unlocked, so existing callers are unchanged.

  **U7 — opt-in reclaim of vanished promoted columns (`planColumnReclamations`).** A promoted column the source stops sending currently lingers all-NULL (non-destructive by design). This adds a **pure, triple-gated, default-OFF** planner: it returns candidates only when the deployment opts in (`ReclaimVanishedColumns`) AND a full sync was observed (`FullSyncCompleted`), and even then only for a column that is BOTH all-NULL across that full sync AND absent from the source. Nothing is dropped by default, and a column holding data is never a candidate. Symmetric to `planPromotions`: the engine only PLANS the drop; the consumer/RSU performs the destructive DDL.

  Both are pure and deterministic (sorted output), matching the existing `decideLengthOverlay` / `reconcileOverflowValue` pattern. Unit-tested (2 lock cases + 4 reclaim cases). No migration; no behavior change unless a caller passes the new options.

### Patch Changes

- f99cbc1: Fix: template-var **child** objects now receive sampled field metadata at discovery, and the parent's addressing key is **resolved from the fetched rows** rather than presupposed.

  A second-layer object whose API path nests under a parent (`/orgs/{OrgId}/events`) resolves its parent IDs through `LoadParentIDs`, which reads the **synced** DB. At discovery nothing is synced yet, so the child yields zero records → it is sampled with no fields (no widths, no PK, no custom-column capture), silently falling back to declared-only metadata. Discovery instead **walks the same DAG sync walks** — parents before children, a child reading its parents — but adapted with a rough per-table record limit (~`maxRecords`) and reading parents from a **live sample** instead of the DB. This is a single recursive routine (`StreamRecordsForDiscovery`), **uniform to all depths**: a template-var child streams its parent by calling the _same routine_ one level up, so a grandparent is sampled identically. Because each level pulls its parent lazily and there is **no per-level cap**, the child's fill-to-N demand propagates up the _entire_ dependency chain to the parentless top — the "fill to N" completion happens at the top of the chain, not locally. A million-row ancestor is streamed and cut off early (record-constrained, unlike sync which walks every row).

  Crucially, the parent's addressing-key **field name is not presupposed**. After fetching the parent it is resolved, in order: (1) a **declared PK** in metadata; else (2) the engine's **value-statistic PK classifier run over the rows fetch just returned** (`pickKeyFromStats` / soft-fallback — discovery-via-fetch, the same determination used everywhere). If neither resolves, the parent is genuinely keyless and its child **adjourns** (caught on the first real sync). No conventional identity name is ever guessed — a field name is never assumed for a field the data doesn't prove is the key.

  Discovery-only and additive: it runs through a dedicated path (the REST `DiscoverySampleRecordStream` override → `StreamRecordsForDiscovery`), so the **sync path** (`FetchWithTemplateVars` → `LoadParentIDs`) is untouched — `ZERO_PARENTS` and the "sync the parent first" DAG contract are unchanged; non-template-var objects are untouched. Multi-var (composition) children are **deferred**: the sampler adjourns them (declared-only until first sync) rather than fire malformed URLs at the vendor. The parent live-sample is an HTTP fetch with no SQL, so it is dialect-agnostic — identical on SQL Server and PostgreSQL. Covered by unit tests: the pre-fix zero-record gap, a declared-PK parent, a **keyless parent whose key is resolved from the fetched rows**, the record bound, and the sync path staying unchanged.

- 11d5b4e: Fix (MJ#3047): quote the primary-key identifier in the content-hash prefetch filter so an integration object whose PK column name is a SQL reserved word (e.g. Zendesk `custom_objects.key`) no longer silently loses idempotency.

  `IntegrationEngine.PrefetchContentHashes` built its bulk stored-hash lookup as `WHERE key IN (…)` with the PK identifier unquoted. For a reserved-word PK the database rejects the query; because the prefetch is best-effort it swallows the error and returns nothing, so the content-hash idempotent-skip fast path can never engage — every unchanged record is re-written on each sync (inflated `RecordsUpdated`, redundant writes). The filter now quotes the PK identifier(s) **and** value literals through the provider's dialect (`DatabaseProviderBase.Dialect` → `[key]` on SQL Server, `"key"` on PostgreSQL), so it is valid on both targets without reintroducing the SS-brackets-break-Postgres problem the previous unquoted form was guarding against. Filter construction is extracted to a pure `buildContentHashPrefetchFilter` helper with unit tests covering reserved-word single + composite PKs on both dialects.

- 82ca89b: Two catalog-fidelity fixes for the connector discovery/sync pipeline:
  - **Width never shrinks on rediscovery (U2).** `IntegrationSchemaSync`'s per-field overlay assigned the rediscovered `MaxLength` directly, so a rediscovery whose sample happened to be narrower than a prior run shrank the persisted `IOF.Length`. RSU only ever widens the physical column (never shrinks it), so the catalog drifted below the column (catalog `nvarchar(128)` vs column `nvarchar(512)`) and a later apply keyed off the catalog could truncate a value the wider column still holds. The overlay is now a pure `decideLengthOverlay` that grows the persisted width but never shrinks it (a null/undefined source width is "no opinion" — the persisted value sticks).
  - **Stale overflow keys are evicted on re-sync (U4), which also stops phantom promotion (U3).** The custom-overflow write only fired when a record had unmapped fields, so when a source column vanished the record's unmapped set emptied, the write was skipped, and the prior overflow JSON (with the now-gone key) stuck around forever — where a coverage scan could still promote it to a real column. The write now reconciles to the record's CURRENT unmapped keys on every sync (`reconcileOverflowValue`), clearing the column to null when there are none, so a vanished key is evicted the next time its row is synced. Byte-identical for customs-free rows (writing null to an already-null column is a no-op under dirty tracking).

  Both are extracted as pure, unit-tested decision functions (`decideLengthOverlay`, `reconcileOverflowValue`) matching the existing `decideBooleanOverlay` pattern. Code-only, no migration.

- Updated dependencies [45d121b]
- Updated dependencies [21e33fe]
- Updated dependencies [b7cf50f]
- Updated dependencies [f4f11fa]
- Updated dependencies [e370816]
- Updated dependencies [fbee64c]
- Updated dependencies [b2927f1]
- Updated dependencies [6125dcd]
- Updated dependencies [c1f2d3d]
- Updated dependencies [0b1e009]
  - @memberjunction/core@5.45.0
  - @memberjunction/core-entities@5.45.0
  - @memberjunction/global@5.45.0
  - @memberjunction/integration-engine-base@5.45.0
  - @memberjunction/integration-pk-classifier@5.45.0
  - @memberjunction/integration-progress-artifacts@5.45.0

## 5.44.0

### Patch Changes

- Updated dependencies [3633fbb]
- Updated dependencies [1367fbb]
- Updated dependencies [5396d90]
- Updated dependencies [7279819]
- Updated dependencies [d44e430]
- Updated dependencies [6f74b17]
- Updated dependencies [be5ab50]
- Updated dependencies [aa9102d]
- Updated dependencies [2f926df]
- Updated dependencies [863a10d]
- Updated dependencies [2f9b863]
  - @memberjunction/core-entities@5.44.0
  - @memberjunction/core@5.44.0
  - @memberjunction/global@5.44.0
  - @memberjunction/integration-engine-base@5.44.0
  - @memberjunction/integration-pk-classifier@5.44.0
  - @memberjunction/integration-progress-artifacts@5.44.0

## 5.43.0

### Patch Changes

- b98366b: Integration framework hardening for wide-catalog and multi-level connectors (extracted from the 20-connector close-out; no connector-specific code).
  - **Wide-table safety (dialect-driven in-row size + column-count limits).** The row-size knowledge now lives in the dialect abstraction, not in platform string-branching: `SQLDialect` gains `MaxInRowSizeBytes` (SQL Server `8060`, PostgreSQL `null`), `MaxColumnCount` (SQL Server `1024`, PostgreSQL `1600`), and `EstimateInRowBytes(rawSqlType)` (SQL Server's per-type in-row footprint; base default a conservative off-row pointer). `SchemaBuilder` consumes these via `GetDialect()` — for a dialect with a hard in-row limit it keeps all primary-key columns + a declared-priority core subset within budget, defers the rest (they still sync and land in `__mj_integration_CustomOverflow`), and emits a structured warning instead of shipping a table that fails every `INSERT` with `Cannot create a row of size … greater than 8060`; a dialect with no in-row limit (PostgreSQL/TOAST) only gets a soft advisory near its column-count cap. `IntegrationEngine` adds an env-clamped per-table column ceiling (`MJ_INTEGRATION_MAX_COLUMNS_PER_TABLE`, max 1000 = SQL Server's 1024 minus framework column headroom) so column-count-driven failures degrade to a reversible auto-disable at apply time. Proven on netFORUM (wide objects 8/17 → 15/17, zero 8060 INSERT failures); 17 row-size unit tests.
  - **Multi-level template-var traversal.** `BaseRESTIntegrationConnector.ResolveParentForVar` adds a per-variable parent map (`Configuration.parentObjectNames` `{ "<var>": "<SiblingObject>" }`, with optional `parentObjectIDFieldNames`), checked before the existing single-valued `parentObjectName`. This lets a path with more than one template variable (e.g. `/events/{eventCode}/sessions/{sessionCode}/…`) resolve each variable to its own parent object instead of collapsing both to one parent and tripping the `PARENT_CYCLE` guard (→ 0 rows). Backward-compatible: connectors that declare no `parentObjectNames` are unaffected.
  - **Large-catalog ApplyAll performance.** `IntegrationDiscoveryResolver.createEntityAndFieldMaps` reuses the already-in-memory persisted field schema (built in Phase 1) instead of issuing a live per-object `DiscoverFields` describe in a sequential loop, and resolves the target entity via an `O(1)` `schema.table → EntityInfo` map instead of an `O(N²)` scan. This removes the per-object round-trips and ~millions of comparisons that pushed very large catalogs (e.g. Salesforce's ~1,695 objects) past the client timeout with zero maps created.

- Updated dependencies [40eb4e0]
- Updated dependencies [9f6aa87]
- Updated dependencies [9200b13]
- Updated dependencies [ad8d8f1]
- Updated dependencies [a4cdfb0]
  - @memberjunction/core@5.43.0
  - @memberjunction/global@5.43.0
  - @memberjunction/core-entities@5.43.0
  - @memberjunction/integration-engine-base@5.43.0
  - @memberjunction/integration-pk-classifier@5.43.0
  - @memberjunction/integration-progress-artifacts@5.43.0

## 5.42.0

### Minor Changes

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

### Patch Changes

- 6520bea: Add MemberSuite (AMS) integration connector — REST API v2, 196 objects / ~6,000 fields extracted credential-free from MemberSuite's public module swaggers (CRM/membership/events/fundraising/financial). Signed-request auth via auth-helpers, narrow Activity/Certification write surface, runtime custom-field/saved-search discovery, full-record pass-through. Adds the `MemberSuite API` credential type. Also adds the additive `OAuth2TokenRequest.ExtraParams` field required by the existing RhythmConnector (engine patch).
- 5ebf0e9: Add the netFORUM Enterprise (Community Brands AMS) connector — xWeb SOAP/XML route.
  - **`NetForumConnector`** (`@memberjunction/integration-connectors`): integrates netFORUM Enterprise via the xWeb SOAP/XML web service (`netForumXML.asmx`), implemented as SOAP-over-HTTP on `BaseRESTIntegrationConnector`. Two-step `Authenticate` token auth; `GetQuery`/`GetQueryDefinition`/`ExecuteMethod` reads; per-facade `*_last_updated_dt` incremental watermarks; facade CRUD where the xWeb docs establish it. The standard Enterprise object model (34 Integration Objects) is Declared from the public xWeb WSDL; customer-specific queries/views/custom columns are runtime-discovered via `GetQueryDefinition` (`DiscoveryIsAuthoritative=false`), never baked into the connector.
  - **`@memberjunction/integration-engine`**: adds the optional `OAuth2TokenRequest.ExtraParams` field (extra `application/x-www-form-urlencoded` grant-body params, e.g. Auth0 `audience`), forwarded by `OAuth2TokenManager` with standard params taking precedence. This is the engine half of the OAuth2 change `RhythmConnector` already depends on.

  > **Note:** netFORUM's denormalized facades (e.g. `Individual`, `FundraisingGift`) can exceed SQL Server's hard 1024-column-per-table limit when fully flattened; those objects need column-overflow handling at the framework level before they can materialize as single tables.

- Updated dependencies [9b9b484]
- Updated dependencies [6ac8ca4]
- Updated dependencies [2f225e4]
- Updated dependencies [6d970cd]
- Updated dependencies [0fa3cbc]
- Updated dependencies [da5a3dd]
  - @memberjunction/core@5.42.0
  - @memberjunction/integration-engine-base@5.42.0
  - @memberjunction/core-entities@5.42.0
  - @memberjunction/global@5.42.0
  - @memberjunction/integration-pk-classifier@5.42.0
  - @memberjunction/integration-progress-artifacts@5.42.0

## 5.41.0

### Patch Changes

- Updated dependencies [8fd6f59]
- Updated dependencies [2e48d1a]
- Updated dependencies [cd6c5f0]
- Updated dependencies [8c8b658]
- Updated dependencies [659ee5b]
- Updated dependencies [cc604aa]
- Updated dependencies [15b743b]
- Updated dependencies [a5f5472]
- Updated dependencies [ddaa30e]
  - @memberjunction/core@5.41.0
  - @memberjunction/core-entities@5.41.0
  - @memberjunction/integration-engine-base@5.41.0
  - @memberjunction/integration-pk-classifier@5.41.0
  - @memberjunction/integration-progress-artifacts@5.41.0
  - @memberjunction/global@5.41.0

## 5.40.2

### Patch Changes

- @memberjunction/integration-engine-base@5.40.2
- @memberjunction/integration-pk-classifier@5.40.2
- @memberjunction/integration-progress-artifacts@5.40.2
- @memberjunction/core@5.40.2
- @memberjunction/core-entities@5.40.2
- @memberjunction/global@5.40.2

## 5.40.1

### Patch Changes

- Updated dependencies [e50381b]
  - @memberjunction/core@5.40.1
  - @memberjunction/integration-engine-base@5.40.1
  - @memberjunction/integration-pk-classifier@5.40.1
  - @memberjunction/core-entities@5.40.1
  - @memberjunction/integration-progress-artifacts@5.40.1
  - @memberjunction/global@5.40.1

## 5.40.0

### Patch Changes

- Updated dependencies [804f9f6]
- Updated dependencies [73bb233]
- Updated dependencies [43e6c0f]
- Updated dependencies [253a188]
  - @memberjunction/core@5.40.0
  - @memberjunction/core-entities@5.40.0
  - @memberjunction/integration-engine-base@5.40.0
  - @memberjunction/integration-pk-classifier@5.40.0
  - @memberjunction/integration-progress-artifacts@5.40.0
  - @memberjunction/global@5.40.0

## 5.39.0

### Minor Changes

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

### Patch Changes

- a1e2776: Add an idempotent `Upsert` verb to integration connectors, implemented for HubSpot contacts.

  **Engine** (`integration-engine`): a new CRUD verb alongside Create/Update/Delete — a `SupportsUpsert` capability getter and a default-throwing `Upsert(ctx)` on `BaseIntegrationConnector`, a new `UpsertRecordContext` type (carries `Attributes` plus an optional `IDProperty` override of the upsert key), and an optional `UpsertKey` field on `IntegrationObjectInfo` so objects can declare their natural unique business key. Purely additive: existing connectors inherit the throwing default, `UpsertKey` is optional, and the action-generator verb set is unchanged (no auto-generated Upsert action).

  **HubSpot** (`integration-connectors`): `HubSpotConnector` overrides `Upsert` for contacts. This defines an error out of existence — a search-then-create sequence has a window in which a concurrent writer can create the same email-keyed contact, yielding `409 Contact already exists`; rather than catch and special-case that 409, `Upsert` issues a single idempotent call to `POST /crm/v3/objects/<object>/batch/upsert` with a batch of one (`idProperty`/`id` per input, `id` = the upsert-key value), which creates-on-missing and updates-on-existing without a 409, removing the race window entirely. The `idProperty` defaults from the object's `UpsertKey` metadata (`email` for contacts) and is overridable per call. It uses the write-verb error pattern: it never trusts a bare 2xx (a batch envelope reporting `numErrors`, a non-`COMPLETE` status, empty `results`, or a result with no object id all surface as `Success:false`), and a missing key/value fails with a 400 before any API call.

  Note: the single-record `PATCH /crm/v3/objects/contacts/{email}?idProperty=email` was verified live to NOT create-on-missing (404), so the batch/upsert-of-one is the correct single-call idempotent path; the documented multi-input batch caveats (whole-batch 409, no partial upserts) do not apply at size one.

- Updated dependencies [361eb4c]
- Updated dependencies [f4bf584]
- Updated dependencies [3c53858]
- Updated dependencies [db4addf]
- Updated dependencies [0f9acba]
- Updated dependencies [ae74fd5]
- Updated dependencies [1b0f355]
- Updated dependencies [9bc2916]
- Updated dependencies [34fe6d1]
- Updated dependencies [a101a34]
  - @memberjunction/core@5.39.0
  - @memberjunction/core-entities@5.39.0
  - @memberjunction/global@5.39.0
  - @memberjunction/integration-engine-base@5.39.0
  - @memberjunction/integration-pk-classifier@5.39.0
  - @memberjunction/integration-progress-artifacts@5.39.0

## 5.38.0

### Patch Changes

- Updated dependencies [4ee0b06]
- Updated dependencies [30f598d]
- Updated dependencies [748b2e7]
- Updated dependencies [ce7d2f5]
- Updated dependencies [275afda]
- Updated dependencies [6a3ac36]
- Updated dependencies [c0b40c0]
- Updated dependencies [d5a51b3]
- Updated dependencies [3d739a3]
- Updated dependencies [ebb0e3d]
  - @memberjunction/core@5.38.0
  - @memberjunction/core-entities@5.38.0
  - @memberjunction/global@5.38.0
  - @memberjunction/integration-engine-base@5.38.0

## 5.37.0

### Patch Changes

- Updated dependencies [4f15f31]
  - @memberjunction/core@5.37.0
  - @memberjunction/core-entities@5.37.0
  - @memberjunction/integration-engine-base@5.37.0
  - @memberjunction/global@5.37.0

## 5.36.0

### Patch Changes

- Updated dependencies [91036ee]
- Updated dependencies [70fce34]
- Updated dependencies [4d16916]
  - @memberjunction/core-entities@5.36.0
  - @memberjunction/core@5.36.0
  - @memberjunction/integration-engine-base@5.36.0
  - @memberjunction/global@5.36.0

## 5.35.0

### Patch Changes

- Updated dependencies [6fa8e13]
- Updated dependencies [31f2a7f]
- Updated dependencies [c1f1cad]
- Updated dependencies [32c4a02]
- Updated dependencies [9580189]
- Updated dependencies [207cba4]
- Updated dependencies [aedd4dc]
- Updated dependencies [ac4b9a5]
  - @memberjunction/core@5.35.0
  - @memberjunction/core-entities@5.35.0
  - @memberjunction/global@5.35.0
  - @memberjunction/integration-engine-base@5.35.0

## 5.34.1

### Patch Changes

- Updated dependencies [3a35358]
  - @memberjunction/core@5.34.1
  - @memberjunction/integration-engine-base@5.34.1
  - @memberjunction/core-entities@5.34.1
  - @memberjunction/global@5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- Updated dependencies [7d8a0f9]
- Updated dependencies [003317f]
- Updated dependencies [0caffca]
- Updated dependencies [cfffb6d]
- Updated dependencies [e999e0d]
- Updated dependencies [389d356]
- Updated dependencies [ae5cfbd]
- Updated dependencies [6d8ee1a]
- Updated dependencies [72cb92e]
  - @memberjunction/integration-engine-base@5.34.0
  - @memberjunction/core@5.34.0
  - @memberjunction/core-entities@5.34.0
  - @memberjunction/global@5.34.0

## 5.33.0

### Patch Changes

- Updated dependencies [95eb27e]
- Updated dependencies [74b0be0]
- Updated dependencies [5cc5326]
- Updated dependencies [7e4957d]
  - @memberjunction/core@5.33.0
  - @memberjunction/global@5.33.0
  - @memberjunction/integration-engine-base@5.33.0
  - @memberjunction/core-entities@5.33.0

## 5.32.0

### Patch Changes

- Updated dependencies [a7e8b3b]
- Updated dependencies [b9c67ac]
  - @memberjunction/core@5.32.0
  - @memberjunction/integration-engine-base@5.32.0
  - @memberjunction/core-entities@5.32.0
  - @memberjunction/global@5.32.0

## 5.31.0

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- Updated dependencies [fc8b9b8]
- Updated dependencies [cde4d2c]
- Updated dependencies [7ed7a4b]
- Updated dependencies [60e7541]
- Updated dependencies [18be074]
- Updated dependencies [17b8087]
- Updated dependencies [6779c1e]
- Updated dependencies [de34786]
- Updated dependencies [5db36d9]
  - @memberjunction/core-entities@5.31.0
  - @memberjunction/integration-engine-base@5.31.0
  - @memberjunction/core@5.31.0
  - @memberjunction/global@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/integration-engine-base@5.30.1
- @memberjunction/core@5.30.1
- @memberjunction/core-entities@5.30.1
- @memberjunction/global@5.30.1

## 5.30.0

### Minor Changes

- 9154ac7: feat(integration): Salesforce + Sage Intacct pipeline hardening

  **This is in-progress work — not ready to merge.** PR is open for incremental review and discussion.

  ### Sage Intacct connector
  - Range-chunked walk over `RECORDNO` for numeric-PK objects, replacing the previous PK-cursor strategy that silently dropped records when SI's natural scan order wasn't PK-ascending.
  - Upper-bound discovery via exponential probe so termination is exact (not heuristic).
  - Sub-range verification on every completed chunk (independent count of two halves must sum to the parent's count) to catch SI inconsistencies that would otherwise silently undercount.
  - Discovery-probe retry with backoff for transport-only errors; immediate fail-stop on SI API errors (permissions, schema, syntax).
  - `WHENMODIFIED` filter values normalized to SI's `MM/DD/YYYY HH:mm:ss` format — the engine sometimes passes ISO 8601 which SI rejects with `DL02000001`.
  - Bumped `DEFAULT_PAGE_SIZE` from 100 to 1000 (proven safe via probing); legacy single-pull path now hard-fails on full-page-no-resultId instead of silently dropping records via PK-cursor.

  ### Salesforce connector
  - Removed dead `queryLocator` member field. `if (this.queryLocator && ctx.CurrentCursor)` was always false (member never assigned), so every "next batch" call re-executed the original SOQL and returned the same first page until the engine's duplicate-batch guard aborted the entity. Continuation now uses `ctx.CurrentCursor` directly via `FetchNextPage`.
  - Per-batch dedup by `Id` for system metadata sObjects (TabDefinition, FormulaFunctionAllowedType) where SF returns multiple records sharing the placeholder Id `000000000000000AAA`. Drops are logged once per object instead of producing N per-record `UQ_<table>_PK` constraint violations.
  - Removed the over-aggressive `!obj.createable` filter on `isUserRelevantSObject`. Many SF objects are flagged non-createable but carry real customer data (rollups, attachment-link junctions, history-style records).
  - `BuildSOQLQuery` no longer emits `LIMIT batchSize` — that was silently capping every full result set at the page size. Pagination is via SF's native `done` / `nextRecordsUrl`.
  - Watermark comparison uses `>=` instead of `>` so records modified at exactly the watermark instant aren't dropped on the next sync.

  ### IntegrationEngine
  - New typed `SchemaNotGeneratedError` (and `detectSchemaNotGenerated` helper) — `CreateRecord`/`UpdateRecord` now detect the SQL Server `Could not find stored procedure` pattern, throw the typed error, and `ProcessPullSync` fail-stops the entire EntityMap with one `[CONFIGURATION_ERROR]` log line + remaining records marked skipped. Previously every record produced an identical per-record error, drowning sync reports in O(records) duplicates.

  ### Picker → ApplyAll resolver fixes (`IntegrationDiscoveryResolver`)
  - New `resolveSourceObjectsToNames` per-item ID/Name fallback resolver. The old `resolveSourceObjectNames` only honored the IDs path and silently discarded any selection that arrived with `SourceObjectName` only (typical for newly-discovered objects with no IntegrationObject row yet). Real-world impact: 1,156 picker selections were collapsing to 420 IntegrationObjects to 181 generated tables. `LogError` now fires on truly unresolvable selections.
  - `buildTargetConfigs` collects every silent skip into three buckets (`notInSchema`, `noFields`, `noPK`) and emits a single summary line per call: `[buildTargetConfigs summary] requested=X, accepted=Y, dropped=Z (...)`. Lossy stages in the pipeline are now greppable.

  ### SchemaEngine RSU pipeline
  - `executeMigration` chunks oversized migration SQL (>32KB) into batches of 25 statements per `ExecuteSQL` call. Salesforce-class schemas (1100+ tables) produce migrations with 17K+ ALTER TABLE statements as a single batch, which exceeded mssql's client request timeout (30s). Each chunk now resets the timeout clock.

  ### Other
  - `IntegrationSchemaSync` and `IntegrationApplyAllBatch` plumbing for filtered IntrospectSchema flow (Salesforce-only path that describes selected objects rather than a full-org probe).
  - Integration dashboard UI tweaks (connections page rendering for high-FK supertype entities).

### Patch Changes

- 216ddc3: Wrap sequential Save/Delete looops in atomic transcatoins (TransactionGroup client-side BeginTransaction/Commit/Rollback server-side)
- Updated dependencies [c2c5892]
- Updated dependencies [68bf87f]
- Updated dependencies [963f2df]
- Updated dependencies [4729398]
- Updated dependencies [b1f32a4]
- Updated dependencies [c199f3b]
  - @memberjunction/core-entities@5.30.0
  - @memberjunction/core@5.30.0
  - @memberjunction/integration-engine-base@5.30.0
  - @memberjunction/global@5.30.0

## 5.29.0

### Patch Changes

- Updated dependencies [e02e24e]
- Updated dependencies [7006276]
  - @memberjunction/core@5.29.0
  - @memberjunction/core-entities@5.29.0
  - @memberjunction/integration-engine-base@5.29.0
  - @memberjunction/global@5.29.0

## 5.28.0

### Minor Changes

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

### Patch Changes

- Updated dependencies [115e4da]
  - @memberjunction/core@5.28.0
  - @memberjunction/core-entities@5.28.0
  - @memberjunction/integration-engine-base@5.28.0
  - @memberjunction/global@5.28.0

## 5.27.1

### Patch Changes

- Updated dependencies [d18aa6c]
  - @memberjunction/global@5.27.1
  - @memberjunction/integration-engine-base@5.27.1
  - @memberjunction/core@5.27.1
  - @memberjunction/core-entities@5.27.1

## 5.27.0

### Patch Changes

- @memberjunction/integration-engine-base@5.27.0
- @memberjunction/core@5.27.0
- @memberjunction/core-entities@5.27.0
- @memberjunction/global@5.27.0

## 5.26.0

### Patch Changes

- Updated dependencies [55de456]
- Updated dependencies [a1002f4]
  - @memberjunction/core-entities@5.26.0
  - @memberjunction/core@5.26.0
  - @memberjunction/integration-engine-base@5.26.0
  - @memberjunction/global@5.26.0

## 5.25.0

### Patch Changes

- Updated dependencies [fc8cd52]
- Updated dependencies [d6370e8]
- Updated dependencies [7ddf732]
- Updated dependencies [cbcf477]
  - @memberjunction/core@5.25.0
  - @memberjunction/core-entities@5.25.0
  - @memberjunction/integration-engine-base@5.25.0
  - @memberjunction/global@5.25.0

## 5.24.0

### Patch Changes

- Updated dependencies [c318a0c]
- Updated dependencies [1912726]
  - @memberjunction/core@5.24.0
  - @memberjunction/core-entities@5.24.0
  - @memberjunction/integration-engine-base@5.24.0
  - @memberjunction/global@5.24.0

## 5.23.0

### Patch Changes

- Updated dependencies [247df16]
- Updated dependencies [9250070]
- Updated dependencies [513b20c]
- Updated dependencies [44bc22b]
  - @memberjunction/core@5.23.0
  - @memberjunction/global@5.23.0
  - @memberjunction/core-entities@5.23.0
  - @memberjunction/integration-engine-base@5.23.0

## 5.22.0

### Patch Changes

- Updated dependencies [6a5093b]
- Updated dependencies [e123e4b]
- Updated dependencies [f2a6bec]
  - @memberjunction/core@5.22.0
  - @memberjunction/global@5.22.0
  - @memberjunction/integration-engine-base@5.22.0
  - @memberjunction/core-entities@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [c7dfb20]
  - @memberjunction/core@5.21.0
  - @memberjunction/integration-engine-base@5.21.0
  - @memberjunction/core-entities@5.21.0
  - @memberjunction/global@5.21.0

## 5.20.0

### Patch Changes

- Updated dependencies [2298f8a]
  - @memberjunction/core@5.20.0
  - @memberjunction/integration-engine-base@5.20.0
  - @memberjunction/core-entities@5.20.0
  - @memberjunction/global@5.20.0

## 5.19.0

### Patch Changes

- @memberjunction/integration-engine-base@5.19.0
- @memberjunction/core@5.19.0
- @memberjunction/core-entities@5.19.0
- @memberjunction/global@5.19.0

## 5.18.0

### Patch Changes

- Updated dependencies [d2c4e54]
  - @memberjunction/integration-engine-base@5.18.0
  - @memberjunction/core@5.18.0
  - @memberjunction/core-entities@5.18.0
  - @memberjunction/global@5.18.0

## 5.17.0

### Minor Changes

- bbfbf5e: Runtime Schema Update (RSU) system with 32 integration lifecycle API endpoints, schema evolution, sync cancellation, watermark filtering, progress polling, and cascade delete fixes.

### Patch Changes

- Updated dependencies [9881045]
  - @memberjunction/core@5.17.0
  - @memberjunction/integration-engine-base@5.17.0
  - @memberjunction/core-entities@5.17.0
  - @memberjunction/global@5.17.0

## 5.16.0

### Patch Changes

- Updated dependencies [2387400]
- Updated dependencies [11dba07]
  - @memberjunction/core@5.16.0
  - @memberjunction/integration-engine-base@5.16.0
  - @memberjunction/core-entities@5.16.0
  - @memberjunction/global@5.16.0

## 5.15.0

### Patch Changes

- Updated dependencies [662d56b]
- Updated dependencies [d01f697]
  - @memberjunction/core@5.15.0
  - @memberjunction/integration-engine-base@5.15.0
  - @memberjunction/core-entities@5.15.0
  - @memberjunction/global@5.15.0

## 5.14.0

### Minor Changes

- 140fc6d: Add HubSpot v4 association fetch, fix empty-string-to-null coercion for HubSpot datetime fields, widen GetCachedObject/GetCachedFields visibility to protected, and fix OpenAI streaming max_completion_tokens parameter
- 6489cd8: metadata

### Patch Changes

- Updated dependencies [69b5af4]
- Updated dependencies [140fc6d]
- Updated dependencies [6489cd8]
  - @memberjunction/core@5.14.0
  - @memberjunction/integration-engine-base@5.14.0
  - @memberjunction/core-entities@5.14.0
  - @memberjunction/global@5.14.0

## 5.13.0

### Patch Changes

- Updated dependencies [f72b538]
- Updated dependencies [d0d9eba]
  - @memberjunction/core@5.13.0
  - @memberjunction/global@5.13.0
  - @memberjunction/integration-engine-base@5.13.0
  - @memberjunction/core-entities@5.13.0

## 5.12.0

### Minor Changes

- 6f9350c: migration
- 257512b: feat: Integration scheduled job type, YM/HubSpot connector improvements, CodeGen custom view refresh
  - Add ScheduledJobRunID FK to CompanyIntegrationRun and ScheduledJobID FK to CompanyIntegration (migration v5.12.x)
  - Add Integration Sync scheduled job type metadata
  - Pass contextUser through HubSpot credential loading for proper server-side data isolation
  - Make YM connector performance defaults (retries, timeouts, batch size, throttle) overrideable per Configuration JSON
  - CodeGen now auto-emits sp_refreshview for custom base views (BaseViewGenerated=false) so devs don't need to add it manually to migrations
  - BaseIntegrationPointAction scaffold for future write-back actions

### Patch Changes

- Updated dependencies [6f9350c]
- Updated dependencies [05f19ff]
- Updated dependencies [d92502e]
- Updated dependencies [1567293]
- Updated dependencies [1e5d181]
  - @memberjunction/integration-engine-base@5.12.0
  - @memberjunction/core@5.12.0
  - @memberjunction/core-entities@5.12.0
  - @memberjunction/global@5.12.0

## 5.11.0

### Patch Changes

- Updated dependencies [a4c3c81]
  - @memberjunction/core@5.11.0
  - @memberjunction/integration-engine-base@5.11.0
  - @memberjunction/core-entities@5.11.0
  - @memberjunction/global@5.11.0

## 5.10.1

### Patch Changes

- @memberjunction/integration-engine-base@5.10.1
- @memberjunction/core@5.10.1
- @memberjunction/core-entities@5.10.1
- @memberjunction/global@5.10.1

## 5.10.0

### Patch Changes

- Updated dependencies [f2df653]
- Updated dependencies [98e9f15]
- Updated dependencies [5ce18ff]
- Updated dependencies [75dd36b]
  - @memberjunction/core@5.10.0
  - @memberjunction/core-entities@5.10.0
  - @memberjunction/integration-engine-base@5.10.0
  - @memberjunction/global@5.10.0

## 5.9.0

### Minor Changes

- 89b6abe: migration

### Patch Changes

- Updated dependencies [c6a0df2]
- Updated dependencies [194ddf2]
  - @memberjunction/core-entities@5.9.0
  - @memberjunction/global@5.9.0
  - @memberjunction/core@5.9.0
  - @memberjunction/integration-engine-base@5.9.0

## 5.8.0

### Patch Changes

- Updated dependencies [0753249]
  - @memberjunction/core@5.8.0
  - @memberjunction/core-entities@5.8.0
  - @memberjunction/global@5.8.0
