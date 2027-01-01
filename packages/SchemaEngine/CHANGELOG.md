# @memberjunction/schema-engine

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
  - @memberjunction/queue@6.3.0-edge.9
  - @memberjunction/sql-dialect@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- 077e75d: Fix concurrency, ordering, transaction lifecycle, cache invalidation, and state-management bugs across core, global, network, database provider, Redis, and schema engine packages:
  - `@memberjunction/core`: serialize RunView cache invalidations with `ApplyRowChanges`, keep slots stored during a clear or an eviction reachable by invalidation, skip slots that are being rewritten when evicting, hold entity-event batch `pendingEntities` until async cache apply/invalidation finishes, route full `reloadStaleCachedMetadata` reloads through `ReloadMetadata` single-flight locking, and track per-property mutation generations in `BaseEngine` so older external row deltas cannot regress newer rows.
  - `@memberjunction/core-entities`: await any in-flight flush promise before returning in `ApplicationSettingEngine.FlushPendingSettings` and `UserInfoEngine.FlushPendingSettings`.
  - `@memberjunction/core-entities-server`: serialize system-user field-security guard check-and-write paths across concurrent `UserRole` and `EntityFieldPermission` mutations using a transaction-scoped database advisory lock combined with an in-process queue per provider, and roll back a guarded write that reports failure.
  - `@memberjunction/generic-database-provider`: close the `LocalCacheManager` entity-event batch inside `WithTransactionLock` while waiting for the cache store after the lock is released, and promote parent-scope post-commit tasks when nested savepoint creation fails.
  - `@memberjunction/global`: protect `KeyedSerialTaskQueue` callbacks and epoch-scoped flush counters, coalesce concurrent `ShutdownRegistry.ShutdownAll` calls and drain mid-shutdown registrations, record replayable events before live dispatch in `MJGlobal.RaiseEvent`, and isolate `null`/`undefined` vs string cache keys in `ClassFactory.GetRegistration`.
  - `@memberjunction/network-utils`: clamp `RateLimiter` burst capacity to at least `1`, keep throttle freeze windows monotonic in `ReportThrottle`, and move `HttpClient` `OnResponse` callbacks outside the retry loop.
  - `@memberjunction/postgresql-dataprovider`: verify new pools before publishing and guard concurrent `Initialize`/`Close` calls with a lifecycle generation counter in `PGConnectionManager` (a replaced `Initialize` settles with the result of the newer call), and destroy dirty standalone clients or throw on `COMMIT` returning `ROLLBACK` in `PostgreSQLTransactionGroup`.
  - `@memberjunction/redis-provider`: handle failed `WithKeyLock` renewals instead of advancing `confirmedAt`, and retry `SubscribeToChannel` if a concurrent unsubscribe detaches the handler set.
  - `@memberjunction/schema-engine`: fix migration mutex lock stealing, stop post-migration pipeline fallthrough when `RunCodeGen` fails, serialize concurrent `RunPipelineBatch` calls (a waiting batch is validated at once, reported as `run.queued`, and refused with an `RSUError` when the API restarts or after `RSU_PIPELINE_WAIT_TIMEOUT_MS`, default 20 minutes), and prevent `RunPipelineBatchWithRetry` from replaying committed DDL migrations.
  - `@memberjunction/sqlserver-dataprovider`: always mark ended or abandoned physical transaction handles in `_endedHandles`, prevent stale in-flight scans/probes from overwriting invalidated view-column-order and MSTVF capability caches, avoid releasing pinned pool connections while a TDS query is still in-flight after SQL logging rejects, and cancel a request that is still running when its transaction is rolled back.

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
- Updated dependencies [8315c81]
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
  - @memberjunction/sql-dialect@6.3.0-edge.8
  - @memberjunction/queue@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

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
- Updated dependencies [3668d44]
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
  - @memberjunction/sql-dialect@6.3.0-edge.7
  - @memberjunction/queue@6.3.0-edge.7

## 6.3.0-edge.6

### Minor Changes

- 950a469: Add multi-instance connector support (`InstanceCode` and `StorageMode` on `CompanyIntegration`), allowing a single integration connector to run multiple isolated connections in one MemberJunction installation using either `Shared` storage mode (composite Soft PK `(natural_pk, __mj_integration_InstanceCode)`) or `Per Instance` storage mode (dedicated `<integration>_<instanceCode>` schema with distinct `SchemaInfo` entity-name prefixes).

  Note: A fail-closed guard (`LEGACY_SHARED_TABLE_CONFLICT`) prevents a second active connection of the same integration from syncing into legacy single-PK tables in that integration's derived schema until those tables are migrated to a composite key or the second connection uses `'Per Instance'` storage mode.

### Patch Changes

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
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/queue@6.3.0-edge.6
  - @memberjunction/sql-dialect@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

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
  - @memberjunction/queue@6.3.0-edge.5
  - @memberjunction/sql-dialect@6.3.0-edge.5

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
  - @memberjunction/sql-dialect@6.3.0-edge.4
  - @memberjunction/queue@6.3.0-edge.4
  - @memberjunction/global@6.3.0-edge.4

## 6.3.0-edge.3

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
- Updated dependencies [0c36252]
- Updated dependencies [290aa17]
- Updated dependencies [a944b44]
- Updated dependencies [77de7d0]
- Updated dependencies [be86b49]
- Updated dependencies [f386d68]
- Updated dependencies [b628e28]
- Updated dependencies [44fb6a6]
- Updated dependencies [71817de]
- Updated dependencies [497b754]
- Updated dependencies [22ed572]
- Updated dependencies [619fbbd]
- Updated dependencies [09041a8]
  - @memberjunction/core-entities@6.3.0-edge.3
  - @memberjunction/core@6.3.0-edge.3
  - @memberjunction/global@6.3.0-edge.3
  - @memberjunction/sql-dialect@6.3.0-edge.3
  - @memberjunction/queue@6.3.0-edge.3

## 6.3.0-edge.2

### Patch Changes

- 8b8b278: Emit column descriptions on `ALTER TABLE ADD COLUMN` across both `@memberjunction/schema-engine` and `@memberjunction/integration-schema-builder`, and harden description escaping and migration batch/statement splitting in `@memberjunction/sql-dialect`:
  - `@memberjunction/sql-dialect`: drive `SplitStatements` and new `SplitBatches` from each dialect's `DialectLexicalRules` facet (covering single-quoted strings, quoted identifiers, line/block comments, and PostgreSQL `E'...'`/dollar-quoted blocks without misreading `$` inside unquoted identifiers) so `;\n`, `GO`, and `$$` inside description literals never break RSU batch chunking; add `MaxCommentLength` (3,700 UTF-16 code units, surrogate-pair safe, on SQL Server to stay under `sp_addextendedproperty`'s 7,500-byte `sql_variant` limit; uncapped on PostgreSQL) and NUL-byte stripping in `CommentOnObject` / `CommentOnColumn`; quote schema names consistently via `Writer.QuoteSchema` in PostgreSQL `CommentOnObject` / `CommentOnColumn`.
  - `@memberjunction/schema-engine`: emit idempotent column descriptions (`CommentOnColumnIfAbsent`) in `DDLGenerator.GenerateAlterTableAddColumn`, skip whitespace-only / NUL-only descriptions and validate identifiers in `DDLGenerator.GenerateDescriptions`, and route `RuntimeSchemaManager.executeMigration` batch/chunk splitting through `RuntimeSchemaManager.SplitMigrationBatches` and `SQLDialect.SplitBatches`.
  - `@memberjunction/integration-schema-builder`: emit idempotent column descriptions in `DDLGenerator.GenerateAlterTableAddColumn`, delegate all description SQL in `DDLGenerator` (`GenerateDescriptions` / `GenerateExtendedProperties`) to `SQLDialect`, and share frozen, strongly-typed `STANDARD_COLUMN_DESCRIPTIONS` across `DDLGenerator`, `SchemaBuilder`, and `SchemaEvolution` (existing already-present columns on evolved tables are not retroactively backfilled).
  - `@memberjunction/integration-test-suite`: add live-database check `integration-schema-pipeline.ISP5` verifying `ALTER TABLE ADD COLUMN` column descriptions, multi-line `;\n`/`GO`/`$$` preservation, `MaxCommentLength` truncation, whitespace-only skipping, and re-run idempotency through `RuntimeSchemaManager.SplitMigrationBatches`.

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
- Updated dependencies [8b8b278]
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
  - @memberjunction/sql-dialect@6.3.0-edge.2
  - @memberjunction/queue@6.3.0-edge.2

## 6.3.0-edge.1

### Patch Changes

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
  - @memberjunction/queue@6.3.0-edge.1
  - @memberjunction/sql-dialect@6.3.0-edge.1

## 6.3.0-edge.0

### Patch Changes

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
- Updated dependencies [6c6f0dc]
- Updated dependencies [6fd9fb7]
- Updated dependencies [70b5e38]
- Updated dependencies [28cec7d]
- Updated dependencies [b68d388]
- Updated dependencies [66fcfde]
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
  - @memberjunction/sql-dialect@6.3.0-edge.0
  - @memberjunction/queue@6.3.0-edge.0

## 6.2.0

### Minor Changes

- 6770aad: CodeGen keeps EntityField metadata in step with the views and procedures it regenerates, and fails the run when a step fails instead of reporting success.
  - Custom and layered base views are refreshed live, inner view first, before fields are synced; orphaned EntityField rows are pruned across every entity once per run, and the Sequence renumber no longer collides on them (#4050, #4336, #4737, #5976, #6028).
  - Self-referencing keys that still have `Root*` fields or a `GetRootID` function keep their hierarchy after the 6.1 opt-in change (#5976).
  - IS-A child entities keep the foreign-key metadata of inherited fields (#4569).
  - Stale create/update/delete procedures are found by comparing them with what CodeGen generates (#3343); expression column defaults no longer produce procedures that fail to compile (#4000).
  - `spDeleteEntityWithCoreDependencies` handles every reference to an entity from a checked-in policy and runs in one transaction (#3546).
  - The runtime schema update path resolves `additionalSchemaInfo` from the config file's folder and fails when CodeGen creates no entity for a table (#5858).
  - Batch, script and step failures are collected and the run exits non-zero listing all of them.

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

- c8bbfce: The GitHub App JWT the RSU commit step mints expires 9 minutes out instead of exactly GitHub's 10-minute maximum, so a server clock slightly ahead of GitHub's is no longer refused.
- effedda: The Runtime Schema Update commit-and-PR step can authenticate with a GitHub App. When no `GITHUB_TOKEN`/`GH_TOKEN` is set it mints an installation token from `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID` and `GITHUB_APP_PRIVATE_KEY` (or `_PATH`), scoped to the one repository named by `RSU_GITHUB_REPO`, so a deployment that provides the App instead of a token no longer ends the step with "GitHub token not found" and leaves its migration and generated code uncommitted.
- 14c7719: The runtime schema update is observable across its own restart: the progress emitter can resume a run (manifest preserved, sequence continues), RSU run artifacts carry the connection id so they are readable over the API, and the post-restart half emits `CreateEntityMaps` and `StartSync` steps before closing the run.

  A run is also survivable and stoppable. Listing runs now applies its filters and limit to the run manifests before hydrating anything, and a finished run's counts, warnings, event count and final event come from the `result.json` the emitter already wrote — so `IntegrationListRuns` with `limit:1` reads one journal instead of every journal four times. Retention prunes by run start time and sacrifices finished runs before result-less ones, so a stranded run's evidence is no longer the first thing deleted. `MJ_INTEGRATION_RUN_ARTIFACT_ROOT` moves the artifact tree out of the directory a deploy swaps. And the RSU compile runs with bounded turbo concurrency in its own process group, is killed (group-wide) when it exceeds its timeout instead of running on unattended, reports elapsed time while it runs, and fails the pipeline before the commit and restart steps rather than restarting the API onto an uncompiled tree.

- 48c974e: A runtime schema update survives the process being killed, and says so if it doesn't. Child builds get a heap ceiling sized to free memory instead of inheriting the parent's, so a large build can no longer take down the server. Pending work is recorded before the build starts, so a restart resumes it. At startup, MJServer closes out any run a dead process left open (`SweepInterruptedRuns`) and marks it failed with a `process-killed` result, so the wizard and the active-operations panel stop waiting on it.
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
- Updated dependencies [4c97994]
- Updated dependencies [397ae9a]
- Updated dependencies [08b3d7b]
- Updated dependencies [20650af]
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
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [8c120db]
- Updated dependencies [9a2d7cc]
- Updated dependencies [3ab85f9]
- Updated dependencies [aac148b]
- Updated dependencies [17a4137]
- Updated dependencies [e1942c7]
- Updated dependencies [b4afc13]
- Updated dependencies [c7d1170]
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
  - @memberjunction/sql-dialect@6.2.0
  - @memberjunction/queue@6.2.0

## 6.2.0-edge.8

### Patch Changes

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
  - @memberjunction/queue@6.2.0-edge.8
  - @memberjunction/sql-dialect@6.2.0-edge.8

## 6.2.0-edge.7

### Patch Changes

- c8bbfce: The GitHub App JWT the RSU commit step mints expires 9 minutes out instead of exactly GitHub's 10-minute maximum, so a server clock slightly ahead of GitHub's is no longer refused.
- effedda: The Runtime Schema Update commit-and-PR step can authenticate with a GitHub App. When no `GITHUB_TOKEN`/`GH_TOKEN` is set it mints an installation token from `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID` and `GITHUB_APP_PRIVATE_KEY` (or `_PATH`), scoped to the one repository named by `RSU_GITHUB_REPO`, so a deployment that provides the App instead of a token no longer ends the step with "GitHub token not found" and leaves its migration and generated code uncommitted.
- 14c7719: The runtime schema update is observable across its own restart: the progress emitter can resume a run (manifest preserved, sequence continues), RSU run artifacts carry the connection id so they are readable over the API, and the post-restart half emits `CreateEntityMaps` and `StartSync` steps before closing the run.

  A run is also survivable and stoppable. Listing runs now applies its filters and limit to the run manifests before hydrating anything, and a finished run's counts, warnings, event count and final event come from the `result.json` the emitter already wrote — so `IntegrationListRuns` with `limit:1` reads one journal instead of every journal four times. Retention prunes by run start time and sacrifices finished runs before result-less ones, so a stranded run's evidence is no longer the first thing deleted. `MJ_INTEGRATION_RUN_ARTIFACT_ROOT` moves the artifact tree out of the directory a deploy swaps. And the RSU compile runs with bounded turbo concurrency in its own process group, is killed (group-wide) when it exceeds its timeout instead of running on unattended, reports elapsed time while it runs, and fails the pipeline before the commit and restart steps rather than restarting the API onto an uncompiled tree.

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
- Updated dependencies [4c0eaec]
- Updated dependencies [6779eed]
- Updated dependencies [397ae9a]
- Updated dependencies [89a5b59]
- Updated dependencies [4ef13d6]
- Updated dependencies [8b90b41]
- Updated dependencies [509d2aa]
- Updated dependencies [9a2d7cc]
- Updated dependencies [36a3f9e]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
- Updated dependencies [aca4317]
- Updated dependencies [b0b2cc9]
  - @memberjunction/global@6.2.0-edge.7
  - @memberjunction/core-entities@6.2.0-edge.7
  - @memberjunction/core@6.2.0-edge.7
  - @memberjunction/sql-dialect@6.2.0-edge.7
  - @memberjunction/queue@6.2.0-edge.7

## 6.2.0-edge.6

### Minor Changes

- 6770aad: CodeGen keeps EntityField metadata in step with the views and procedures it regenerates, and fails the run when a step fails instead of reporting success.
  - Custom and layered base views are refreshed live, inner view first, before fields are synced; orphaned EntityField rows are pruned across every entity once per run, and the Sequence renumber no longer collides on them (#4050, #4336, #4737, #5976, #6028).
  - Self-referencing keys that still have `Root*` fields or a `GetRootID` function keep their hierarchy after the 6.1 opt-in change (#5976).
  - IS-A child entities keep the foreign-key metadata of inherited fields (#4569).
  - Stale create/update/delete procedures are found by comparing them with what CodeGen generates (#3343); expression column defaults no longer produce procedures that fail to compile (#4000).
  - `spDeleteEntityWithCoreDependencies` handles every reference to an entity from a checked-in policy and runs in one transaction (#3546).
  - The runtime schema update path resolves `additionalSchemaInfo` from the config file's folder and fails when CodeGen creates no entity for a table (#5858).
  - Batch, script and step failures are collected and the run exits non-zero listing all of them.

### Patch Changes

- 48c974e: A runtime schema update survives the process being killed, and says so if it doesn't. Child builds get a heap ceiling sized to free memory instead of inheriting the parent's, so a large build can no longer take down the server. Pending work is recorded before the build starts, so a restart resumes it. At startup, MJServer closes out any run a dead process left open (`SweepInterruptedRuns`) and marks it failed with a `process-killed` result, so the wizard and the active-operations panel stop waiting on it.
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
- Updated dependencies [4c97994]
- Updated dependencies [d296edd]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [68f5c01]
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
  - @memberjunction/sql-dialect@6.2.0-edge.6
  - @memberjunction/global@6.2.0-edge.6
  - @memberjunction/queue@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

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
- Updated dependencies [c7d1170]
- Updated dependencies [5f707d1]
- Updated dependencies [dc38250]
  - @memberjunction/core-entities@6.2.0-edge.5
  - @memberjunction/core@6.2.0-edge.5
  - @memberjunction/global@6.2.0-edge.5
  - @memberjunction/sql-dialect@6.2.0-edge.5
  - @memberjunction/queue@6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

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
- Updated dependencies [20650af]
- Updated dependencies [1ea4085]
- Updated dependencies [aee2d53]
- Updated dependencies [25f7b82]
- Updated dependencies [90829e3]
- Updated dependencies [aac148b]
- Updated dependencies [e1942c7]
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
  - @memberjunction/sql-dialect@6.2.0-edge.4
  - @memberjunction/global@6.2.0-edge.4
  - @memberjunction/queue@6.2.0-edge.4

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
  - @memberjunction/sql-dialect@6.2.0-edge.3
  - @memberjunction/queue@6.2.0-edge.3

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
  - @memberjunction/queue@6.2.0-edge.2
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
  - @memberjunction/sql-dialect@6.2.0-edge.1
  - @memberjunction/queue@6.2.0-edge.1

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
  - @memberjunction/queue@6.2.0-edge.0
  - @memberjunction/global@6.2.0-edge.0
  - @memberjunction/sql-dialect@6.2.0-edge.0

## 6.1.0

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

### Patch Changes

- 80fcb61: Memory/resource leak fixes surfaced by the Round 13 audit: drain previously-discarded `fetch()` response bodies at six call sites (BlackForestLabs, IntegrationDiscoveryResolver's webhook sender, WebPageContentAction's content-too-large guard, the React runtime's external component registry client, and RuntimeSchemaManager's restart poll) so undici no longer pins keep-alive connections; bound `RemoteBrowserActionResolver`'s process-lifetime screencast/audio-stream idempotency maps with a TTL sweep so a crashed or disconnected session no longer leaks a permanent entry; add missing SQL connection-pool `'error'` listeners (ComponentRegistry's server, DBAutoDoc's three drivers) and close DBAutoDoc's connection pool on its error path so a failed analysis run no longer leaves it open for the rest of the CLI process.
- 6d130a5: Publish Runtime Schema Update runs to the integration progress stream, so an RSU is observable the way a sync or a connector build is.

  `IntegrationRunKind` has always included `'RSU'` and `RUN_KIND_TO_TOPIC` has always mapped it to an `'RSU'` subscription channel, but nothing in production ever published to it — the channel carried no traffic and `IntegrationTailRunEvents` had no RSU runs to tail. The only live signal was polling `RuntimeSchemaUpdateStatus`, which reports the _current_ step and nothing else: no history, no durable record, and nothing readable at all across the mid-run API restart the pipeline performs on itself as one of its own steps. A run that failed after that restart left no artifact to inspect.

  `@memberjunction/schema-engine` now publishes framework-free lifecycle events (`run.start` / `step.start` / `step.end` / `run.end`) through an opt-in `PipelineObserver`, defaulting to `null` so a process that never registers one (the CLI, tests) pays nothing. `@memberjunction/server` translates them onto the progress-artifact stream, so an RSU run produces the same `manifest.json` / `progress.jsonl` / `result.json` triple as any other run kind. The split is deliberate: SchemaEngine sits below the progress-artifacts package and must not depend on it, so the emitter lifecycle lives one layer up where both are already dependencies.

  This makes RSU runs **observable, not resumable** — a retry re-enters the pipeline and is legitimately a new run with its own start/end pair, not a continuation. What survives the mid-run restart is the record, not the run.

  Correctness details: `run.end` publishes from a `finally` so it fires on normal completion, early validation failure, and a throw that produces no result at all — without the last case an observer's run would stay in flight forever. `runStep` is the single chokepoint for step publication, and a `recordStep` helper replaces the three remaining direct `steps.push` sites so a step cannot be recorded without being published. Counts are emitted once at run level in migrations, never per step: a per-step quartet would make a 12-step single-migration run report `processed: 12`. A failed step is a `stage.error` rather than a `stage.complete`, because a per-item failure does not abort the batch.

  `RSUProgressBridge` is a `BaseSingleton`. Its `CurrentRunID` exists so a resolver that has just triggered an RSU can hand its client a run to tail, and that is only reachable if the instance is — previously the bridge was constructed inside its registration function and the sole surviving reference was the observer closure, leaving the accessor unreachable from any caller. `Configure()` supplies emitter options (a settable property because `BaseSingleton` requires a zero-argument constructor) and `Reset()` returns the bridge to idle without emitting a terminal event, so process-wide state cannot leak between runs or hold an interval open.

- 3014248: Post-restart RSU work gets a bounded second chance instead of failing on first error.

  RSU is a long chain — migrations, CodeGen, a git commit, a compile, a restart — and a failure
  partway through the post-restart consumer is frequently transient: the process was restarted
  mid-consumption, or one provider call failed. That item was marked Failed terminally, so the objects
  it would have mapped were silently never mapped and the only recovery was for someone to notice and
  re-apply the connector by hand.

  `RuntimeSchemaManager.RetryPendingWork` re-queues such an item with an incremented `Attempts` count,
  leaving the row Pending. Two guards keep it from becoming a loop: the attempt budget
  (`MAX_RSU_PENDING_ATTEMPTS`, 3) and the requirement that something still be outstanding.

  The retry carries only the objects that have NOT been mapped yet, so each attempt is strictly
  smaller and one poison object cannot keep re-running its healthy siblings. When the budget is spent
  the item is failed terminally as before, but the message now names the objects that were never
  mapped — that message is the operator's only signal.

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
- Updated dependencies [1fdd5d0]
- Updated dependencies [44fca09]
- Updated dependencies [2741d46]
- Updated dependencies [4eb87c5]
- Updated dependencies [048c5ce]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [8ad04e8]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [f5ec13b]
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
  - @memberjunction/sql-dialect@6.1.0
  - @memberjunction/queue@6.1.0

## 6.1.0-edge.7

### Patch Changes

- Updated dependencies [a987913]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [c996a56]
- Updated dependencies [c996a56]
- Updated dependencies [076fa5d]
- Updated dependencies [44fca09]
- Updated dependencies [cf2484c]
- Updated dependencies [97aefcc]
- Updated dependencies [4cdfdcf]
- Updated dependencies [7fcdc2d]
  - @memberjunction/core-entities@6.1.0-edge.7
  - @memberjunction/core@6.1.0-edge.7
  - @memberjunction/sql-dialect@6.1.0-edge.7
  - @memberjunction/global@6.1.0-edge.7
  - @memberjunction/queue@6.1.0-edge.7

## 6.1.0-edge.6

### Patch Changes

- 80fcb61: Memory/resource leak fixes surfaced by the Round 13 audit: drain previously-discarded `fetch()` response bodies at six call sites (BlackForestLabs, IntegrationDiscoveryResolver's webhook sender, WebPageContentAction's content-too-large guard, the React runtime's external component registry client, and RuntimeSchemaManager's restart poll) so undici no longer pins keep-alive connections; bound `RemoteBrowserActionResolver`'s process-lifetime screencast/audio-stream idempotency maps with a TTL sweep so a crashed or disconnected session no longer leaks a permanent entry; add missing SQL connection-pool `'error'` listeners (ComponentRegistry's server, DBAutoDoc's three drivers) and close DBAutoDoc's connection pool on its error path so a failed analysis run no longer leaves it open for the rest of the CLI process.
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
  - @memberjunction/sql-dialect@6.1.0-edge.6
  - @memberjunction/queue@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- 3014248: Post-restart RSU work gets a bounded second chance instead of failing on first error.

  RSU is a long chain — migrations, CodeGen, a git commit, a compile, a restart — and a failure
  partway through the post-restart consumer is frequently transient: the process was restarted
  mid-consumption, or one provider call failed. That item was marked Failed terminally, so the objects
  it would have mapped were silently never mapped and the only recovery was for someone to notice and
  re-apply the connector by hand.

  `RuntimeSchemaManager.RetryPendingWork` re-queues such an item with an incremented `Attempts` count,
  leaving the row Pending. Two guards keep it from becoming a loop: the attempt budget
  (`MAX_RSU_PENDING_ATTEMPTS`, 3) and the requirement that something still be outstanding.

  The retry carries only the objects that have NOT been mapped yet, so each attempt is strictly
  smaller and one poison object cannot keep re-running its healthy siblings. When the budget is spent
  the item is failed terminally as before, but the message now names the objects that were never
  mapped — that message is the operator's only signal.

- Updated dependencies [b1b24d7]
- Updated dependencies [c42c0e8]
- Updated dependencies [1a2ce13]
- Updated dependencies [1940a4d]
- Updated dependencies [1d2ffd4]
- Updated dependencies [d66a26a]
- Updated dependencies [23c2521]
- Updated dependencies [4eb87c5]
- Updated dependencies [5fc861f]
- Updated dependencies [905820a]
  - @memberjunction/core-entities@6.1.0-edge.5
  - @memberjunction/core@6.1.0-edge.5
  - @memberjunction/global@6.1.0-edge.5
  - @memberjunction/sql-dialect@6.1.0-edge.5
  - @memberjunction/queue@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- Updated dependencies [e533ce5]
- Updated dependencies [4586215]
- Updated dependencies [e2ad3c0]
- Updated dependencies [a5f92d2]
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
  - @memberjunction/global@6.1.0-edge.4
  - @memberjunction/core@6.1.0-edge.4
  - @memberjunction/sql-dialect@6.1.0-edge.4
  - @memberjunction/queue@6.1.0-edge.4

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

### Patch Changes

- 6d130a5: Publish Runtime Schema Update runs to the integration progress stream, so an RSU is observable the way a sync or a connector build is.

  `IntegrationRunKind` has always included `'RSU'` and `RUN_KIND_TO_TOPIC` has always mapped it to an `'RSU'` subscription channel, but nothing in production ever published to it — the channel carried no traffic and `IntegrationTailRunEvents` had no RSU runs to tail. The only live signal was polling `RuntimeSchemaUpdateStatus`, which reports the _current_ step and nothing else: no history, no durable record, and nothing readable at all across the mid-run API restart the pipeline performs on itself as one of its own steps. A run that failed after that restart left no artifact to inspect.

  `@memberjunction/schema-engine` now publishes framework-free lifecycle events (`run.start` / `step.start` / `step.end` / `run.end`) through an opt-in `PipelineObserver`, defaulting to `null` so a process that never registers one (the CLI, tests) pays nothing. `@memberjunction/server` translates them onto the progress-artifact stream, so an RSU run produces the same `manifest.json` / `progress.jsonl` / `result.json` triple as any other run kind. The split is deliberate: SchemaEngine sits below the progress-artifacts package and must not depend on it, so the emitter lifecycle lives one layer up where both are already dependencies.

  This makes RSU runs **observable, not resumable** — a retry re-enters the pipeline and is legitimately a new run with its own start/end pair, not a continuation. What survives the mid-run restart is the record, not the run.

  Correctness details: `run.end` publishes from a `finally` so it fires on normal completion, early validation failure, and a throw that produces no result at all — without the last case an observer's run would stay in flight forever. `runStep` is the single chokepoint for step publication, and a `recordStep` helper replaces the three remaining direct `steps.push` sites so a step cannot be recorded without being published. Counts are emitted once at run level in migrations, never per step: a per-step quartet would make a 12-step single-migration run report `processed: 12`. A failed step is a `stage.error` rather than a `stage.complete`, because a per-item failure does not abort the batch.

  `RSUProgressBridge` is a `BaseSingleton`. Its `CurrentRunID` exists so a resolver that has just triggered an RSU can hand its client a run to tail, and that is only reachable if the instance is — previously the bridge was constructed inside its registration function and the sole surviving reference was the observer closure, leaving the accessor unreachable from any caller. `Configure()` supplies emitter options (a settable property because `BaseSingleton` requires a zero-argument constructor) and `Reset()` returns the bridge to idle without emitting a terminal event, so process-wide state cannot leak between runs or hold an interval open.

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
- Updated dependencies [1fdd5d0]
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [f5ec13b]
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
  - @memberjunction/sql-dialect@6.1.0-edge.3
  - @memberjunction/queue@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- Updated dependencies [080f4cd]
- Updated dependencies [8288711]
- Updated dependencies [48ff99f]
- Updated dependencies [fccd0b2]
- Updated dependencies [0967ba7]
- Updated dependencies [de343b5]
- Updated dependencies [15319b4]
  - @memberjunction/global@6.1.0-edge.2
  - @memberjunction/core@6.1.0-edge.2
  - @memberjunction/queue@6.1.0-edge.2
  - @memberjunction/sql-dialect@6.1.0-edge.2

## 6.1.0-edge.1

### Patch Changes

- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
  - @memberjunction/core@6.1.0-edge.1
  - @memberjunction/queue@6.1.0-edge.1
  - @memberjunction/global@6.1.0-edge.1
  - @memberjunction/sql-dialect@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- Updated dependencies [9699d0e]
- Updated dependencies [052b4c7]
- Updated dependencies [841e6ea]
- Updated dependencies [1d88e00]
- Updated dependencies [27e4d09]
  - @memberjunction/core@6.1.0-edge.0
  - @memberjunction/queue@6.1.0-edge.0
  - @memberjunction/global@6.1.0-edge.0
  - @memberjunction/sql-dialect@6.1.0-edge.0

## 6.0.0

### Patch Changes

- Updated dependencies [a2670a9]
  - @memberjunction/core@6.0.0
  - @memberjunction/queue@6.0.0
  - @memberjunction/global@6.0.0
  - @memberjunction/sql-dialect@6.0.0

## 5.51.0

### Patch Changes

- Updated dependencies [a8fc549]
  - @memberjunction/core@5.51.0
  - @memberjunction/queue@5.51.0
  - @memberjunction/global@5.51.0
  - @memberjunction/sql-dialect@5.51.0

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

- Updated dependencies [623dfc5]
- Updated dependencies [ce6374c]
- Updated dependencies [deb02b4]
- Updated dependencies [0ba33b3]
- Updated dependencies [dd04a24]
  - @memberjunction/core@5.50.0
  - @memberjunction/queue@5.50.0
  - @memberjunction/global@5.50.0
  - @memberjunction/sql-dialect@5.50.0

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
  - @memberjunction/global@5.49.0
  - @memberjunction/queue@5.49.0
  - @memberjunction/sql-dialect@5.49.0

## 5.48.0

### Patch Changes

- Updated dependencies [09e1b4b]
  - @memberjunction/core@5.48.0
  - @memberjunction/queue@5.48.0
  - @memberjunction/global@5.48.0
  - @memberjunction/sql-dialect@5.48.0

## 5.47.0

### Patch Changes

- Updated dependencies [b216f2b]
- Updated dependencies [06a1e44]
- Updated dependencies [31da520]
  - @memberjunction/core@5.47.0
  - @memberjunction/sql-dialect@5.47.0
  - @memberjunction/queue@5.47.0
  - @memberjunction/global@5.47.0

## 5.46.0

### Patch Changes

- Updated dependencies [d526470]
- Updated dependencies [84fa44c]
  - @memberjunction/core@5.46.0
  - @memberjunction/queue@5.46.0
  - @memberjunction/global@5.46.0
  - @memberjunction/sql-dialect@5.46.0

## 5.45.1

### Patch Changes

- @memberjunction/queue@5.45.1
- @memberjunction/core@5.45.1
- @memberjunction/global@5.45.1
- @memberjunction/sql-dialect@5.45.1

## 5.45.0

### Patch Changes

- Updated dependencies [45d121b]
- Updated dependencies [21e33fe]
- Updated dependencies [b7cf50f]
- Updated dependencies [f4f11fa]
- Updated dependencies [e370816]
- Updated dependencies [fbee64c]
- Updated dependencies [b2927f1]
- Updated dependencies [c1f2d3d]
- Updated dependencies [0b1e009]
  - @memberjunction/core@5.45.0
  - @memberjunction/global@5.45.0
  - @memberjunction/queue@5.45.0
  - @memberjunction/sql-dialect@5.45.0

## 5.44.0

### Patch Changes

- Updated dependencies [5396d90]
- Updated dependencies [7279819]
- Updated dependencies [d44e430]
- Updated dependencies [6f74b17]
- Updated dependencies [2f9b863]
  - @memberjunction/core@5.44.0
  - @memberjunction/global@5.44.0
  - @memberjunction/queue@5.44.0
  - @memberjunction/sql-dialect@5.44.0

## 5.43.0

### Patch Changes

- Updated dependencies [40eb4e0]
- Updated dependencies [9f6aa87]
- Updated dependencies [b98366b]
- Updated dependencies [ad8d8f1]
- Updated dependencies [a4cdfb0]
  - @memberjunction/core@5.43.0
  - @memberjunction/global@5.43.0
  - @memberjunction/sql-dialect@5.43.0
  - @memberjunction/queue@5.43.0

## 5.42.0

### Patch Changes

- Updated dependencies [9b9b484]
- Updated dependencies [2f225e4]
- Updated dependencies [0fa3cbc]
  - @memberjunction/core@5.42.0
  - @memberjunction/global@5.42.0
  - @memberjunction/queue@5.42.0
  - @memberjunction/sql-dialect@5.42.0

## 5.41.0

### Patch Changes

- Updated dependencies [8fd6f59]
- Updated dependencies [cd6c5f0]
- Updated dependencies [8c8b658]
- Updated dependencies [659ee5b]
- Updated dependencies [cc604aa]
- Updated dependencies [15b743b]
- Updated dependencies [a5f5472]
- Updated dependencies [ddaa30e]
  - @memberjunction/core@5.41.0
  - @memberjunction/queue@5.41.0
  - @memberjunction/global@5.41.0
  - @memberjunction/sql-dialect@5.41.0

## 5.40.2

### Patch Changes

- @memberjunction/core@5.40.2
- @memberjunction/global@5.40.2
- @memberjunction/queue@5.40.2
- @memberjunction/sql-dialect@5.40.2

## 5.40.1

### Patch Changes

- Updated dependencies [e50381b]
  - @memberjunction/core@5.40.1
  - @memberjunction/queue@5.40.1
  - @memberjunction/global@5.40.1
  - @memberjunction/sql-dialect@5.40.1

## 5.40.0

### Patch Changes

- Updated dependencies [804f9f6]
- Updated dependencies [73bb233]
- Updated dependencies [43e6c0f]
  - @memberjunction/core@5.40.0
  - @memberjunction/queue@5.40.0
  - @memberjunction/global@5.40.0
  - @memberjunction/sql-dialect@5.40.0

## 5.39.0

### Patch Changes

- Updated dependencies [361eb4c]
- Updated dependencies [f4bf584]
- Updated dependencies [3c53858]
- Updated dependencies [ae74fd5]
- Updated dependencies [9bc2916]
- Updated dependencies [a101a34]
  - @memberjunction/core@5.39.0
  - @memberjunction/global@5.39.0
  - @memberjunction/queue@5.39.0
  - @memberjunction/sql-dialect@5.39.0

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
  - @memberjunction/global@5.38.0
  - @memberjunction/sql-dialect@5.38.0
  - @memberjunction/queue@5.38.0

## 5.37.0

### Patch Changes

- Updated dependencies [4f15f31]
  - @memberjunction/core@5.37.0
  - @memberjunction/queue@5.37.0
  - @memberjunction/global@5.37.0
  - @memberjunction/sql-dialect@5.37.0

## 5.36.0

### Patch Changes

- Updated dependencies [70fce34]
- Updated dependencies [4d16916]
  - @memberjunction/core@5.36.0
  - @memberjunction/queue@5.36.0
  - @memberjunction/global@5.36.0
  - @memberjunction/sql-dialect@5.36.0

## 5.35.0

### Patch Changes

- Updated dependencies [6fa8e13]
- Updated dependencies [c1f1cad]
- Updated dependencies [9580189]
- Updated dependencies [207cba4]
- Updated dependencies [aedd4dc]
- Updated dependencies [ac4b9a5]
  - @memberjunction/core@5.35.0
  - @memberjunction/global@5.35.0
  - @memberjunction/queue@5.35.0
  - @memberjunction/sql-dialect@5.35.0

## 5.34.1

### Patch Changes

- Updated dependencies [3a35358]
  - @memberjunction/core@5.34.1
  - @memberjunction/queue@5.34.1
  - @memberjunction/global@5.34.1
  - @memberjunction/sql-dialect@5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- Updated dependencies [7d8a0f9]
- Updated dependencies [003317f]
- Updated dependencies [cfffb6d]
- Updated dependencies [e999e0d]
- Updated dependencies [389d356]
- Updated dependencies [ae5cfbd]
- Updated dependencies [6d8ee1a]
- Updated dependencies [72cb92e]
  - @memberjunction/sql-dialect@5.34.0
  - @memberjunction/core@5.34.0
  - @memberjunction/global@5.34.0
  - @memberjunction/queue@5.34.0

## 5.33.0

### Patch Changes

- Updated dependencies [95eb27e]
- Updated dependencies [74b0be0]
- Updated dependencies [5cc5326]
- Updated dependencies [312fcee]
- Updated dependencies [7e4957d]
- Updated dependencies [7add405]
  - @memberjunction/core@5.33.0
  - @memberjunction/sql-dialect@5.33.0
  - @memberjunction/global@5.33.0
  - @memberjunction/queue@5.33.0

## 5.32.0

### Patch Changes

- Updated dependencies [a7e8b3b]
- Updated dependencies [b9c67ac]
  - @memberjunction/core@5.32.0
  - @memberjunction/queue@5.32.0
  - @memberjunction/global@5.32.0
  - @memberjunction/sql-dialect@5.32.0

## 5.31.0

### Minor Changes

- dfab537: Database Designer prompts and SchemaEngine fixes:
  - **Agent Manager prompt**: deterministic schema-work guard that fails loudly when the user's request implies schema work but the plan didn't include `pendingSchemaChanges`, instead of silently building an agent that depends on tables that were never created.
  - **Database Designer prompt**: success messages now require `entityName` on every `open:resource` actionableCommand so the "View [Entity] Entity" buttons actually navigate.
  - **Schema Designer prompt**: UDT entities are explicitly UUID-only at the PK layer; the agent now declines non-UUID PK requests on UDT targets instead of silently overriding the user's INT request. Column removals must omit the column from the desired `Columns` array (not tag it with a fabricated `__DELETE__` marker), and the agent must be explicit that the SQL column is left in place and must be dropped manually.
  - **SchemaEngine.SchemaEvolution**: `GenerateEvolutionMigration` now throws when the diff contains only column removals (no adds or modifications). Previously this case emitted SQL comments for each removal that executed as no-ops while the rest of the pipeline reported success — a false-success bug for destructive operations. Removed-column comments are also rewritten as explicit "DROP NOT EXECUTED" warnings.

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- Updated dependencies [7ed7a4b]
- Updated dependencies [9457655]
- Updated dependencies [60e7541]
- Updated dependencies [18be074]
- Updated dependencies [17b8087]
- Updated dependencies [6779c1e]
- Updated dependencies [de34786]
- Updated dependencies [5db36d9]
  - @memberjunction/core@5.31.0
  - @memberjunction/global@5.31.0
  - @memberjunction/queue@5.31.0
  - @memberjunction/sql-dialect@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/core@5.30.1
- @memberjunction/global@5.30.1
- @memberjunction/queue@5.30.1
- @memberjunction/sql-dialect@5.30.1

## 5.30.0

### Patch Changes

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

- Updated dependencies [68bf87f]
- Updated dependencies [963f2df]
- Updated dependencies [4729398]
- Updated dependencies [b1f32a4]
- Updated dependencies [c199f3b]
  - @memberjunction/core@5.30.0
  - @memberjunction/queue@5.30.0
  - @memberjunction/global@5.30.0
  - @memberjunction/sql-dialect@5.30.0

## 5.29.0

### Patch Changes

- e02e24e: Query rendering pipeline redesign: fix Bug D (Nunjucks expression inside SQL string literal breaks ORDER BY detection), consolidate duplicated ORDER BY logic into shared analyzer, add RenderPipeline entry point with diagnostic tracing, introduce structural parser and symbol table for composition IR, and integrate SQL dialect objects throughout the parser removing all hardcoded dialect switch statements. SQL comments are now stripped before template evaluation instead of escaped. Production callers (RunQuery, TestQuerySQL) delegate to RenderPipeline. 65+ new tests including recursive CTEs, PostgreSQL dialect variants, and comment-stripping coverage.

  Query dashboard and form UI improvements: replace flat category dropdowns with hierarchical tree dropdowns, default new query category to active folder context, add per-folder create buttons, expose Reusable/CacheEnabled/AuditQueryRuns fields in entity form Details panel, add saving indicator with spinner overlay, fix sub-entity delete by reloading fresh entity copies, and fix tree dropdown not showing pre-selected text for branch-only configurations. Fix extraction pipeline not cleaning up stale Query Fields and Query Entities when extraction produces no results, with 9 regression tests.

- Updated dependencies [e02e24e]
  - @memberjunction/core@5.29.0
  - @memberjunction/sql-dialect@5.29.0
  - @memberjunction/queue@5.29.0
  - @memberjunction/global@5.29.0

## 5.28.0

### Patch Changes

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

- Updated dependencies [115e4da]
  - @memberjunction/core@5.28.0
  - @memberjunction/queue@5.28.0
  - @memberjunction/global@5.28.0
  - @memberjunction/sql-dialect@5.28.0

## 5.27.1

### Patch Changes

- Updated dependencies [d18aa6c]
  - @memberjunction/global@5.27.1
  - @memberjunction/core@5.27.1
  - @memberjunction/queue@5.27.1
  - @memberjunction/sql-dialect@5.27.1

## 5.27.0

### Patch Changes

- @memberjunction/core@5.27.0
- @memberjunction/global@5.27.0
- @memberjunction/queue@5.27.0
- @memberjunction/sql-dialect@5.27.0

## 5.26.0

### Patch Changes

- Updated dependencies [a1002f4]
  - @memberjunction/core@5.26.0
  - @memberjunction/queue@5.26.0
  - @memberjunction/global@5.26.0
  - @memberjunction/sql-dialect@5.26.0

## 5.25.0

### Patch Changes

- Updated dependencies [fc8cd52]
  - @memberjunction/core@5.25.0
  - @memberjunction/queue@5.25.0
  - @memberjunction/global@5.25.0
  - @memberjunction/sql-dialect@5.25.0

## 5.24.0

### Patch Changes

- Updated dependencies [c318a0c]
- Updated dependencies [1912726]
  - @memberjunction/core@5.24.0
  - @memberjunction/queue@5.24.0
  - @memberjunction/global@5.24.0
  - @memberjunction/sql-dialect@5.24.0

## 5.23.0

### Patch Changes

- Updated dependencies [247df16]
- Updated dependencies [9250070]
- Updated dependencies [513b20c]
- Updated dependencies [44bc22b]
  - @memberjunction/core@5.23.0
  - @memberjunction/global@5.23.0
  - @memberjunction/queue@5.23.0
  - @memberjunction/sql-dialect@5.23.0

## 5.22.0

### Patch Changes

- Updated dependencies [6a5093b]
- Updated dependencies [e123e4b]
- Updated dependencies [f2a6bec]
  - @memberjunction/core@5.22.0
  - @memberjunction/global@5.22.0
  - @memberjunction/queue@5.22.0
  - @memberjunction/sql-dialect@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [c7dfb20]
  - @memberjunction/core@5.21.0
  - @memberjunction/queue@5.21.0
  - @memberjunction/global@5.21.0
  - @memberjunction/sql-dialect@5.21.0

## 5.20.0

### Patch Changes

- Updated dependencies [2298f8a]
  - @memberjunction/core@5.20.0
  - @memberjunction/queue@5.20.0
  - @memberjunction/global@5.20.0
  - @memberjunction/sql-dialect@5.20.0

## 5.19.0

### Patch Changes

- @memberjunction/core@5.19.0
- @memberjunction/global@5.19.0
- @memberjunction/queue@5.19.0
- @memberjunction/sql-dialect@5.19.0

## 5.18.0

### Patch Changes

- @memberjunction/queue@5.18.0
- @memberjunction/core@5.18.0
- @memberjunction/global@5.18.0
- @memberjunction/sql-dialect@5.18.0

## 5.17.0

### Minor Changes

- bbfbf5e: Runtime Schema Update (RSU) system with 32 integration lifecycle API endpoints, schema evolution, sync cancellation, watermark filtering, progress polling, and cascade delete fixes.

### Patch Changes

- Updated dependencies [9881045]
  - @memberjunction/core@5.17.0
  - @memberjunction/queue@5.17.0
  - @memberjunction/global@5.17.0
  - @memberjunction/sql-dialect@5.17.0
