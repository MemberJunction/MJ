import { z } from 'zod';
import { DEFAULT_BROADCAST_EXCLUDED_ENTITIES } from './broadcast/broadcastExclusionRegistry.js';
export { DEFAULT_BROADCAST_EXCLUDED_ENTITIES } from './broadcast/broadcastExclusionRegistry.js';
import { DEFAULT_WORK_QUEUE_CONFIG, WorkQueueSchema } from './services/workQueueConfig.js';
import { cosmiconfigSync } from 'cosmiconfig';
import { IsAnonymousUserIdentity, IsSystemUserIdentity, LimitsConfigResolver, LogError, LogStatus, LogStatusEx } from '@memberjunction/core';
import { mergeConfigs, parseBooleanEnv, StrictBoolean } from '@memberjunction/config';
import { TelemetryEnabledDefault } from './telemetryConfigUnits.js';
import { RealtimeEnabledDefault } from './realtimeConfigUnits.js';
import { EngagementBeaconSchema } from './engagementBeaconConfigUnits.js';
import { ClientVersionPolicyConfigSchema } from './clientVersionPolicyConfigUnits.js';
import { ExternalOpsSurfaceConfigSchema } from './externalOpsConfigUnits.js';
import { ZodBooleanWithTransforms as zodBooleanWithTransforms } from './zodConfigBoolean.js';
import { ArtifactGuestSharingEnabledDefault } from './magicLinkConfigUnits.js';
import { ResolveServerRole, type ServerRole } from './serverRoleConfigUnits.js';
import { NormalizeInviteOnlyUserHandling } from './auth/inviteOnlyPolicy.js';
import { RegisterBulkEditPreviewTokenKeyMaterial } from './operations/bulkEditPreviewKeyMaterial.js';
import { DEFAULT_ROUTE_RATE_LIMITS, type RouteRateLimitName } from './routeRateLimitConfigUnits.js';
import {
  RegisterServerUserImpersonationConfig,
  UserImpersonationConfigSchema,
  UserImpersonationDefaultsFromEnv,
  type UserImpersonationConfig,
} from './userImpersonationConfigUnits.js';
import {
  AgentRunWatchdogDefaultsFromEnv,
  AgentRunWatchdogSchema,
  AgentSessionsDefaultsFromEnv,
  AgentSessionsSchema,
  ConversationDetailReconcilerDefaultsFromEnv,
  ConversationDetailReconcilerSchema,
  TaskGraphDispatcherDefaultsFromEnv,
  TaskGraphDispatcherSchema,
} from './backgroundSweepConfigUnits.js';

const explorer = cosmiconfigSync('mj', { searchStrategy: 'global' });

const userHandlingInfoSchema = z.object({
  autoCreateNewUsers: z.boolean().optional().default(false),
  /** When true, auto-provisioning is restricted to the domains in `newUserAuthorizedDomains`. */
  newUserLimitedToAuthorizedDomains: z.boolean().optional().default(false),
  /**
   * Authorized **email domains** for auto-provisioned users — e.g. `['example.com', '*.example.org']`.
   *
   * These are matched against the domain of the email address in the verified identity token, NOT
   * against the browser `Origin` / frontend hostname. If you are upgrading from a build that
   * compared these to the request origin, replace any frontend hostnames here (`app.example.com`,
   * `localhost`) with the email domains your users actually sign in with.
   *
   * `*` wildcards are supported and match in full: `*.example.com` matches `mail.example.com` but
   * NOT `example.com` — list both if you need both.
   */
  newUserAuthorizedDomains: z.array(z.string()).optional().default([]),
  newUserRoles: z.array(z.string()).optional().default([]),
  updateCacheWhenNotFound: z.boolean().optional().default(false),
  updateCacheWhenNotFoundDelay: z.number().optional().default(30000),
  /**
   * The internal user whose context creates new user records. Matched against `User.Name` FIRST,
   * then `User.Email` — so either spelling of an existing user resolves. On a stock database the
   * system user is `Name='System'` / `Email='not.set@nowhere.com'`; both reach it.
   *
   * When unset, or when the value matches no user, resolution falls back to the system user and
   * then to the lowest-ID active Owner. See `src/auth/principals.ts`.
   */
  contextUserForNewUserCreation: z.string().optional().default(''),
  CreateUserApplicationRecords: z.boolean().optional().default(false),
  UserApplications: z.array(z.string()).optional().default([]),
  /**
   * Build each auto-created user as a copy of a template user (`User.IsTemplate`), so new people start
   * with its pinned apps, views, settings, dashboards and conversations. `email` names the template;
   * `preset` is the `MJ: Users` clone preset to apply (default `template`). The copy takes the roles
   * and apps of the template, so `newUserRoles`, `CreateUserApplicationRecords` and `UserApplications`
   * apply only when the template can't be used, in which case a plain user is created as before.
   */
  newUserTemplate: z
    .object({
      email: z.string(),
      preset: z.string().optional().default('template'),
    })
    .optional(),
  /**
   * When true, enables **invite-only external authentication mode**:
   * - Refuses uninvited sign-ins with an explicit authentication error (`autoCreateNewUsers` forced off).
   * - Refuses unverified external email claims (`requireVerifiedEmail` forced on; fails closed unless
   *   the provider is explicitly exempted in `verifiedEmailOptionalProviders` and never negated).
   * - Never auto-grants `'UI'` or any `newUserRoles` (`newUserRoles` forced empty).
   *
   * Defaults to `false` to preserve existing open/domain-gated deployments.
   */
  inviteOnly: z.boolean().optional().default(false),
  /**
   * When true (or automatically implied by `inviteOnly: true`), external JWT sign-ins must carry
   * a verified email assertion (`email_verified === true` or Entra ID `xms_edov === true`).
   */
  requireVerifiedEmail: z.boolean().optional().default(false),
  /**
   * Provider names (`'azure'`) or issuer URLs whose tokens may omit standard OIDC `email_verified`
   * claims under `inviteOnly`/`requireVerifiedEmail` (e.g. Microsoft Entra ID tenants). An explicit
   * `email_verified: false` or `xms_edov: false` claim is ALWAYS refused regardless of this list.
   */
  verifiedEmailOptionalProviders: z.array(z.string()).optional().default([]),
});

const databaseSettingsInfoSchema = z.object({
  connectionTimeout: z.number(),
  requestTimeout: z.number(),
  metadataCacheRefreshInterval: z.number(),
  dbReadOnlyUsername: z.string().optional(),
  dbReadOnlyPassword: z.string().optional(),
  concurrencyCheck: z.enum(['off', 'log', 'enforce']).optional().default('off'),
  deltaUpdates: z.boolean().optional().default(true),
  /**
   * Load the saved-query metadata into the metadata object, for code that still reads the
   * deprecated `Metadata.Queries`, `QueryFields`, … getters. Off by default: `QueryEngine` is the
   * source of query metadata, and saving a query then refreshes no metadata. Removed in 7.0. Every
   * server sharing a metadata cache should use the same setting.
   */
  loadQueryMetadata: z.boolean().optional().default(false),
  typedQueryDrift: z.enum(['warn', 'throw']).optional().default('warn'),
  connectionPool: z.object({
    max: z.number().optional().default(50),
    min: z.number().optional().default(5),
    readOnlyMax: z.number().optional(),
    /**
     * SQL Server dedicated read-only pool only. By default the driver executes a
     * validation query on checkout. Opt into a local socket check on deployments
     * that tolerate finding a half-open connection on the next real read.
     */
    readOnlyValidation: z.enum(['query', 'socket']).optional(),
    idleTimeoutMillis: z.number().optional().default(30000),
    acquireTimeoutMillis: z.number().optional().default(30000),
    /**
     * How many MJAPI instances share the database. Only used by the PostgreSQL startup check that
     * warns when the pools of every instance together could exceed the server's `max_connections`.
     */
    expectedInstances: z.number().int().positive().optional(),
  }).optional().default({}),
  /** PostgreSQL-only connection settings. Each has a `PG_*` environment variable that overrides it. */
  postgres: z.object({
    /** TLS for every PostgreSQL pool. See `BuildPgSslConfig` in `@memberjunction/postgresql-dataprovider`. */
    ssl: z.object({
      /** `disable` | `require` | `verify-ca` | `verify-full`. Default: `disable` for local hosts, else `verify-full`. Env: `PG_SSL_MODE`. */
      mode: z.enum(['disable', 'require', 'verify-ca', 'verify-full']).optional(),
      /** PEM bundle of trusted CAs. Env: `PG_SSL_CA_FILE`. */
      caFile: z.string().optional(),
      /** Name to check the server certificate against. Env: `PG_SSL_SERVERNAME`. */
      serverName: z.string().optional(),
    }).optional(),
    /** `password` (default), or a token mode such as `azure-entra` or `aws-rds-iam`. Env: `PG_AUTH_MODE`. */
    authMode: z.string().optional(),
    /**
     * A read replica (Aurora reader endpoint, Azure read replica, HorizonDB replica) for the
     * read-only pools, which still log in with the read-only login. Replicas lag the primary, so by
     * default only the ad-hoc pool (caller-supplied SQL, reports, agents) moves there; application
     * RunView reads stay on the primary so a save is visible to the next read.
     */
    readReplica: z.object({
      /** Env: `PG_READ_REPLICA_HOST`. */
      host: z.string().optional(),
      /** Env: `PG_READ_REPLICA_PORT`. Defaults to the primary's port. */
      port: z.number().int().positive().optional(),
      /** `adhoc` (default): only the ad-hoc pool. `all-read-only`: the application read-only pool too. Env: `PG_READ_REPLICA_POOLS`. */
      pools: z.enum(['adhoc', 'all-read-only']).optional(),
    }).optional(),
  }).optional(),
});
 
const viewingSystemInfoSchema = z.object({
  enableSmartFilters: z.boolean().optional(),
});

const restApiOptionsSchema = z.object({
  enabled: z.boolean().default(true),
  includeEntities: z.array(z.string()).optional(),
  excludeEntities: z.array(z.string()).optional(),
  includeSchemas: z.array(z.string()).optional(),
  excludeSchemas: z.array(z.string()).optional(),
});

const sqlLoggingOptionsSchema = z.object({
  formatAsMigration: z.boolean().optional().default(false),
  statementTypes: z.enum(['queries', 'mutations', 'both']).optional().default('both'),
  batchSeparator: z.string().optional().default('GO'),
  /**
   * When set, enables variable-count-based batch separation.
   * A batch separator is emitted only when the accumulated DECLARE @ count reaches this threshold,
   * instead of after every statement. Prevents hitting SQL Server's 10,000-variable-per-batch limit
   * on large migration files while avoiding one GO per statement. Recommended: 200.
   * Set to 0 to use the legacy per-statement behavior.
   */
  variableBatchThreshold: z.coerce.number().optional().default(200),
  prettyPrint: z.boolean().optional().default(true),
  logRecordChangeMetadata: z.boolean().optional().default(false),
  retainEmptyLogFiles: z.boolean().optional().default(false),
  verboseOutput: z.boolean().optional().default(false),
});

const sqlLoggingSchema = z.object({
  enabled: z.boolean().optional().default(false),
  defaultOptions: sqlLoggingOptionsSchema.optional().default({}),
  allowedLogDirectory: z.string().optional().default('./logs/sql'),
  maxActiveSessions: z.number().optional().default(5),
  autoCleanupEmptyFiles: z.boolean().optional().default(true),
  sessionTimeout: z.number().optional().default(3600000), // 1 hour
});

const authProviderSchema = z.object({
  name: z.string(),
  type: z.string(),
  issuer: z.string(),
  audience: z.string(),
  jwksUri: z.string(),
  clientId: z.string().optional(),
  clientSecret: z.string().optional(),
  tenantId: z.string().optional(),
  domain: z.string().optional(),
  /**
   * When true, sign-in needs the token's `email_verified` claim to be true, and only its `email`
   * claim is used to find the user. Off by default because some providers (for example Microsoft
   * Entra ID) do not send `email_verified`. A token with `email_verified: false` is refused either way.
   */
  requireVerifiedEmail: z.boolean().optional(),
}).passthrough(); // Allow additional provider-specific fields

const componentRegistrySchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  apiKey: z.string().optional(),
  cache: z.boolean().optional().default(true),
  timeout: z.number().optional(),
  retryPolicy: z.object({
    maxRetries: z.number().optional(),
    initialDelay: z.number().optional(),
    maxDelay: z.number().optional(),
    backoffMultiplier: z.number().optional(),
  }).optional(),
  headers: z.record(z.string()).optional(),
}).passthrough(); // Allow additional fields

/**
 * Unified notification delivery (#5983). Each names a configured Communication Provider; unset falls back to the
 * NOTIFICATION_EMAIL_PROVIDER / NOTIFICATION_SMS_PROVIDER environment variables, then SendGrid / Twilio.
 *
 * SMS is bring-your-own-carrier: `smsProviders` is an ordered fallback chain (e.g. `['Telnyx', 'Twilio']`) that takes
 * precedence over the single `smsProvider` (env: NOTIFICATION_SMS_PROVIDERS, comma-separated). `smsMessageType` names
 * the provider message type to send as (env: NOTIFICATION_SMS_MESSAGE_TYPE, default 'Standard SMS').
 */
const notificationsSchema = z.object({
  emailProvider: z.string().optional(),
  emailSenderId: z.string().optional(),
  smsProvider: z.string().optional(),
  smsProviders: z.array(z.string()).optional(),
  smsMessageType: z.string().optional(),
  pushProvider: z.string().optional(),
  webPushProvider: z.string().optional(),
  webPush: z.object({
    subject: z.string().optional(),
    publicKey: z.string().optional(),
    privateKey: z.string().optional(),
    ttlSeconds: z.number().int().positive().optional(),
  }).optional(),
  appBaseUrl: z.string().optional(),
  allowFallbackEmailWithoutTemplate: z.boolean().optional(),
  minPrivacyMode: z.enum(['Full', 'TitleOnly', 'Generic']).optional(),
}).passthrough();

const scheduledJobsSchema = z.object({
  enabled: z.boolean().optional().default(false),
  systemUserEmail: z.string().optional().default('system@memberjunction.org'),
  maxConcurrentJobs: z.number().optional().default(5),
  defaultLockTimeout: z.number().optional().default(600000), // 10 minutes in ms
  staleLockCleanupInterval: z.number().optional().default(300000), // 5 minutes in ms
  /**
   * Longest the scheduler sleeps when nothing is due, and how often it re-reads the user routine
   * index (#6217). Without Redis, a routine saved on another server reaches this one only through
   * that re-read, and a scheduled job added or moved earlier without a cache event only at the next
   * wake, so this bounds how late such a change applies. Minimum 1.
   */
  routineIndexRefreshMinutes: z.number().min(1).optional().default(60),
  /**
   * How long a due job whose driver class this server does not have is left alone before one failed
   * run and one notification record it (#7922). Must outlast the gap between a deployment's database
   * step and its new server code going live. Minimum 1.
   */
  missingDriverGraceMinutes: z.number().min(1).optional().default(360),
  /**
   * Shortest time in milliseconds between database checks for scheduled jobs written without a
   * pub/sub notification (e.g. when Redis is unavailable or rows are modified via raw SQL). The
   * check runs only when the scheduler wakes, so it can be later: up to `routineIndexRefreshMinutes`
   * while no job is due, and not at all while there are no active jobs. Default 300000 (5 minutes);
   * 0 disables the check. A failed pub/sub subscription is retried independently of it.
   */
  jobReconcileIntervalMs: z.number().min(0).optional().default(300000),
});

/**
 * Event-loop stall monitor (MJ #5510). MJAPI serves HTTP, WebSockets, scheduled jobs and agent runs
 * from one event loop, so a synchronous phase of background work stalls every interactive user.
 * When a sampling window's worst event-loop delay reaches `warnThresholdMs`, one warning is logged
 * with the lag, the heap and the agent runs / scheduled jobs in flight; `/healthcheck` reports the
 * latest window's lag (not the heap: `/healthcheck` is unauthenticated).
 */
const eventLoopMonitorSchema = z.object({
  enabled: z.boolean().optional().default(true),
  warnThresholdMs: z.number().optional().default(1000),
  sampleIntervalMs: z.number().optional().default(5000),
});

/**
 * Integration sync worker (PR 1 item 8). When enabled, this process polls
 * `CompanyIntegrationRun` for `Status='Queued'` rows, atomically claims them, executes
 * the sync, and releases. The claim sproc is the mutual exclusion, so any number of
 * processes may run a worker against the same database.
 */
const integrationSyncWorkerSchema = z.object({
  /** Master switch — off by default so existing deployments keep running syncs inline. */
  enabled: z.boolean().optional().default(false),
  /** Email of the user the worker executes syncs as. */
  systemUserEmail: z.string().optional().default('system@memberjunction.org'),
  /** How often to poll the queue, in ms. */
  pollingIntervalMs: z.number().optional().default(15000),
  /** Maximum runs this worker executes concurrently. */
  maxConcurrentRuns: z.number().optional().default(3),
});

const queryDialectSchema = z.object({
  /** When true, saving a Query entity auto-generates QuerySQL entries for configured target dialects */
  autoConvertOnSave: zodBooleanWithTransforms().default(false),
  /** List of SQLDialect PlatformKey values to auto-convert to (e.g., ['postgresql']) */
  targetPlatforms: z.array(z.string()).optional().default([]),
});

const multiTenancySchema = z.object({
  /** Master switch — when false (default), no tenant isolation is applied */
  enabled: zodBooleanWithTransforms().default(false),
  /** How the tenant ID is determined for each request */
  contextSource: z.enum(['header', 'linkedEntity', 'custom']).default('header'),
  /** HTTP header name used when contextSource is 'header' */
  tenantHeader: z.string().default('X-Tenant-ID'),
  /** Whether scopedEntities is an allowlist or denylist of entities to filter */
  scopingStrategy: z.enum(['allowlist', 'denylist']).default('denylist'),
  /** Entities included/excluded from tenant filtering based on scopingStrategy */
  scopedEntities: z.array(z.string()).default([]),
  /** When true, entities in the __mj core schema are never tenant-filtered */
  autoExcludeCoreEntities: zodBooleanWithTransforms().default(true),
  /** Default column name containing the tenant identifier */
  defaultTenantColumn: z.string().default('OrganizationID'),
  /** Per-entity overrides for the tenant column name: { "EntityName": "ColumnName" } */
  entityColumnMappings: z.record(z.string()).default({}),
  /** Roles that bypass tenant filtering entirely */
  adminRoles: z.array(z.string()).default(['Admin', 'System']),
  /** Write protection mode: 'strict' rejects, 'log' warns, 'off' skips validation */
  writeProtection: z.enum(['strict', 'log', 'off']).default('strict'),
});

const telemetrySchema = z.object({
  // NOTE: MJ_TELEMETRY_ENABLED is read in DEFAULT_SERVER_CONFIG, not here.
  //
  // A Zod `.default()` only fires when the key is ABSENT from the parsed object, and
  // DEFAULT_SERVER_CONFIG — the base of the config merge — always supplies `telemetry.enabled`.
  // The key is therefore never absent, so a `.default(process.env...)` here could never take
  // effect. Owning it in one place keeps the env var working and stops this line from claiming
  // a behaviour it does not have.
  enabled: zodBooleanWithTransforms().default(true),
  level: z.enum(['minimal', 'standard', 'verbose', 'debug']).optional().default('standard'),
});

/**
 * A host `mj.config.cjs` `serverExtensions[]` entry. Only `DriverClass` is required: an entry whose
 * DriverClass an Open App package already publishes is an OVERLAY (MergeServerExtensionConfigs) and
 * may set just the fields it overrides — `{ DriverClass: 'X', OwnsCORS: false }` — without repeating
 * `RootPath`. `Enabled` has no schema default for the same reason: a defaulted `true` would silently
 * re-enable an extension the package ships disabled. Whether the MERGED entry is complete (a valid
 * `RootPath`; `Enabled` defaults to true) is validated after the merge, by prepareServerExtensionConfigs,
 * which reports an incomplete host-only entry instead of mounting it.
 */
export const ServerExtensionSchema = z.object({
  Enabled: z.boolean().optional(),
  DriverClass: z.string(),
  RootPath: z.string().optional(),
  Settings: z.record(z.unknown()).default({})
}).passthrough();

export const CacheSettingsSchema = z.object({
  /** Per-process allowance for repeated columnar and legacy row result bodies in MiB. Zero disables reuse. */
  columnarMemoMB: z.number().finite().nonnegative().optional(),
  /** Per-process allowance for retained `MJ_Metadata` dataset bodies in MiB. Zero disables retention. */
  metadataDatasetMemoMB: z.number().finite().nonnegative().optional(),
  /** Maximum total estimated memory for all cached results in MB. Default: 150. Set to 0 to disable memory-based eviction. */
  maxMemoryMB: z.number().optional().default(150),
  /** Maximum percentage of total cache memory that any single entity can occupy. Default: 50. Set to 0 to disable. */
  maxPercentOfCachePerEntity: z.number().optional().default(50),
  /**
   * Ceiling on any ONE cache entry. 'auto' (the default) derives it from maxMemoryMB, so the
   * largest entity the server caches scales with the memory the cache was given; a number is an
   * explicit stricter percentage of maxMemoryMB; 0 removes the ceiling. Leave it on 'auto' unless
   * a specific entry must be kept out of the cache — an entry declined by the ceiling is re-read
   * from the database on every call, and the server logs which maxMemoryMB would admit it.
   */
  maxEntryPercentOfCache: z.union([z.number(), z.literal('auto')]).optional().default('auto'),
  /** Default TTL in seconds. 0 = no TTL, rely on event-based invalidation. Default: 0. */
  defaultTTLSeconds: z.number().optional().default(0),
  /** Interval in seconds for periodic eviction sweep. 0 = disabled. Default: 300 (5 minutes). */
  evictionSweepIntervalSeconds: z.number().optional().default(300),
  /** Enable verbose cache logging (hits, misses, evictions). Default: false. */
  verboseLogging: z.boolean().optional().default(false),
  /**
   * Entity names whose FULL ROW may ride along with a cache-invalidation broadcast.
   *
   * The cache-invalidation subscription is delivered to EVERY connected client with no per-user
   * filter (see CacheInvalidationResolver), so any row named here is disclosed to every signed-in
   * session, whatever row-level security or tenant scoping would otherwise apply to reading it.
   *
   * Defaults to `[]`: invalidation still carries the entity name and primary key, which is all a
   * client needs to evict, and the client re-fetches through the normal read path where access
   * control applies. Listing an entity re-enables the apply-in-place optimisation for it — correct
   * only for reference data every signed-in user is allowed to read.
   *
   * What the re-fetch costs depends on the consumer. `ConversationEngine` re-reads the ONE record
   * by primary key. `BaseEngine` (every engine subclass with `AutoRefresh`, the default) applies a
   * remote save in place only when the row is present, so without it a remote save falls through to
   * a full reload of each matching config — a `RunView` of that entity, not a keyed read. Remote
   * deletes still apply in place from the primary key. Engine-cached reference entities that every
   * signed-in user may read are the ones worth listing here.
   *
   * `['*']` opts every entity in, restoring the previous behaviour. Only safe on a deployment where
   * every signed-in user may read every row of every entity.
   */
  recordDataBroadcastEntities: z.array(z.string()).optional().default([]),
  /**
   * Expiry, in seconds, of entries in the shared Redis cache (used when REDIS_URL is set). The
   * REDIS_TTL_SECONDS environment variable overrides it. 0 stores entries without expiry. When
   * neither is set, the Redis provider's default applies (one hour).
   */
  sharedCacheTTLSeconds: z.number().int().nonnegative().optional(),
  /**
   * Longest a read from the shared Redis cache waits, in milliseconds, before it is answered as a
   * cache miss and the server reads the database instead. Writes and invalidations have no limit.
   * The REDIS_READ_TIMEOUT_MS environment variable overrides it. 0 waits without a limit. When
   * neither is set, 2000.
   */
  redisReadTimeoutMs: z.number().int().nonnegative().optional(),
  /**
   * How often, in seconds, loaded engines compare their rows with the database and reload what
   * changed without an MJ event (direct SQL, other applications). With a shared cache one server
   * does it per interval. 0 = disabled. Default: 300 (5 minutes).
   */
  engineSweepIntervalSeconds: z.number().int().nonnegative().optional().default(300),
  /**
   * How often, in seconds, the user cache compares two row counts and the newest update timestamp
   * with the database and reloads only when they differ. The cache already refreshes on MJ writes
   * (locally and, with a shared cache, on other servers); this covers changes made outside MJ.
   * 0 = disabled. Default: 300 (5 minutes).
   */
  userCacheCheckIntervalSeconds: z.number().int().nonnegative().optional().default(300),
  /**
   * How often, in seconds, the user cache reloads every user on one of its staleness checks. This
   * bounds staleness from changes made outside MJ that no check can name — such as raw SQL committed
   * beyond the check's lookback — to six hours by default. Each run costs one full read per replica
   * (13–21 s at 341k users); replicas spread out by a random offset of up to one check interval. It
   * runs only where the staleness check does (peers share the cache, or users may change without an
   * event), so a single-process, trusted cache is never woken. 0 = disabled. Default: 21600 (6 hours).
   */
  userCacheReconcileIntervalSeconds: z.number().int().nonnegative().optional().default(21600),
  /**
   * Whether a user change this server announces to its peers by user ID is ALSO announced with the
   * legacy reload notice (the user-cache stamp). Default: true, so servers running an earlier 6.2.x
   * release — which understand only the stamp — still reload during a rolling upgrade; this release
   * answers the stamp with a delta check rather than a full reload. Set it to false once every
   * server runs this release: that removes the fleet-wide check per user change.
   */
  userCacheLegacyStampNotice: z.boolean().optional().default(true),
  /**
   * How often to compare this process's metadata with the database, in seconds (0 disables).
   * Costs nothing unless an entity the metadata is built from declares
   * `TrustServerCacheCompletely = false`; see `ProviderBase.SweepMetadataAgainstDatabase`.
   */
  metadataSweepIntervalSeconds: z.number().int().nonnegative().optional().default(300),
  /**
   * How long, in seconds, a server holds the shared warm-up turn while it loads its engines, so
   * servers starting together load one at a time and the rest find the cache warm. The lease is
   * renewed while the load runs; this value is both its expiry and how long another server waits
   * for it. 0 disables the turn-taking. Default: 30.
   */
  startupWarmupLeaseSeconds: z.number().int().nonnegative().optional().default(30),
  /**
   * Pluggable cache invalidation broadcast topology configuration.
   * Defaults to `'SequencedRoleBucket'` (Topology 1 Monotonic Sequence Ring Buffer + Topology 2
   * Role-Fingerprint $O(\text{Roles})$ evaluation & shaping memoizer).
   */
  broadcast: z
    .object({
      provider: z.string().optional().default('SequencedRoleBucket'),
      ringBufferSize: z.number().int().positive().optional().default(5000),
      excludedEntities: z.array(z.string()).optional().default([...DEFAULT_BROADCAST_EXCLUDED_ENTITIES]),
      additionalExcludedEntities: z.array(z.string()).optional().default([]),
      azureWebPubSub: z
        .object({
          endpoint: z.string().optional(),
          hubName: z.string().optional(),
          accessKey: z.string().optional(),
          tokenTtlMinutes: z.number().positive().optional(),
        })
        .optional(),
      awsIoTCore: z
        .object({
          endpoint: z.string().optional(),
          region: z.string().optional(),
          topicPrefix: z.string().optional(),
          accessKeyId: z.string().optional(),
          secretAccessKey: z.string().optional(),
          tokenTtlSeconds: z.number().positive().optional(),
        })
        .optional(),
      gcpPubSub: z
        .object({
          projectId: z.string().optional(),
          topicPrefix: z.string().optional(),
          gatewayUrl: z.string().optional(),
          signingSecret: z.string().optional(),
          tokenTtlSeconds: z.number().positive().optional(),
        })
        .optional(),
    })
    .optional(),
});

const loggingSettingsSchema = z.object({
  graphql: z.object({
    /**
     * When true, emit a redacted variables block per root resolver call via the
     * type-graphql global middleware. Default: false in all environments regardless
     * of NODE_ENV. Env override: `MJ_LOG_GRAPHQL_VARIABLES`.
     *
     * SECURITY: this is an opt-in verbose-echo path for developers debugging locally.
     * The always-on request log line in `context.ts` does NOT emit variables — that
     * is the load-bearing leak fix. This flag is additive on top of the always-on log.
     */
    logVariables: z.boolean().optional().default(false),
  }).optional().default({}),
});

const aiPromptRunsSchema = z.object({
  /**
   * Server default for which template inputs prompt runs store in AIPromptRun.Messages:
   * 'None' (key sizes only), 'Referenced' (keys the templates read) or 'Full'.
   * AIPrompt.TemplateDataCapture and AIPromptParams.TemplateDataCapture override it.
   */
  templateDataCapture: z.enum(['None', 'Referenced', 'Full']).optional(),
});

const corsSchema = z.object({
  /** Allowed origins for CORS. Default ['*'] preserves backward-compatible "allow all" behavior. */
  allowedOrigins: z.array(z.string()).default(['*']),
  /** Whether to include credentials (cookies, auth headers) in CORS responses. */
  allowCredentials: z.boolean().default(true),
  /** How long (seconds) browsers may cache preflight responses. Default 24 hours. */
  maxAge: z.number().default(86400),
});

const startupSchema = z.object({
  /**
   * Startup mode for engine pre-warm: 'full' (all @RegisterForStartup engines run at boot —
   * the right choice for MJAPI) or 'task' (no engines pre-warm; everything lazy-loads on
   * first touch — the right choice for short-lived CLI/script processes). Because
   * mj.config.cjs is shared by every process in a repo, this can be overridden per
   * invocation via the MJ_STARTUP_MODE env var (highest precedence) or programmatically
   * by each entry point. Unset ⇒ each entry point's own default applies.
   */
  mode: z.enum(['full', 'task']).optional(),
});

/** One per-route limiter's settings; defaults come from {@link DEFAULT_ROUTE_RATE_LIMITS}. */
function routeRateLimitSchema(name: RouteRateLimitName) {
  const defaults = DEFAULT_ROUTE_RATE_LIMITS[name];
  return z.object({
    /** When false, the route has no per-route limiter. */
    enabled: z.boolean().default(defaults.enabled),
    /** Window length in milliseconds. */
    windowMs: z.number().default(defaults.windowMs),
    /** Requests allowed per IP per window. */
    maxRequests: z.number().default(defaults.maxRequests),
  }).default({});
}

/**
 * A per-route limiter whose unset fields stay unset, so `CreateCommsWebhookHandler` can fall back
 * field by field: route group → the shared `comms` entry → the route group's default. A schema
 * with defaults would fill every field and the fallback could never apply.
 */
const optionalRouteRateLimitSchema = z.object({
    /** When false, the route has no per-route limiter. */
    enabled: z.boolean().optional(),
    /** Window length in milliseconds. */
    windowMs: z.number().optional(),
    /** Requests allowed per IP per window. */
    maxRequests: z.number().optional(),
}).optional();

const rateLimitSchema = z.object({
  /** Master switch — enabled by default in 6.3+. Set false to disable global/GraphQL/auth limiters. */
  enabled: z.boolean().default(true),
  /** Optional Express `trust proxy` setting for deployments behind a reverse proxy or load balancer. */
  trustProxy: z.union([z.boolean(), z.number(), z.string()]).optional(),
  global: z.object({
    /** Sliding window duration in milliseconds. */
    windowMs: z.number().default(60_000),
    /** Maximum requests per window per IP. */
    maxRequests: z.number().default(1200),
    /** Response body sent when the limit is exceeded. */
    message: z.string().default('Too many requests, please try again later'),
  }).default({}),
  auth: z.object({
    /** Sliding window duration in milliseconds for auth endpoints. */
    windowMs: z.number().default(900_000),
    /** Maximum failed auth attempts per window per IP. */
    maxAttempts: z.number().default(15),
  }).default({}),
  graphql: z.object({
    /** Sliding window duration in milliseconds for GraphQL operations. */
    windowMs: z.number().default(60_000),
    /** Maximum GraphQL operations per window per authenticated user/API key (or IP when unauthenticated). */
    maxRequests: z.number().default(600),
  }).default({}),
  /**
   * Per-route limiters on MJAPI's unauthenticated / capability-token routes. Independent of the
   * `enabled` master switch above: these are ON by default with generous budgets (see
   * `DEFAULT_ROUTE_RATE_LIMITS`). Set `<name>.enabled: false` when a gateway in front of MJAPI
   * already limits the route.
   */
  routes: z.object({
    oauthCallback: routeRateLimitSchema('oauthCallback'),
    oauthAuthenticated: routeRateLimitSchema('oauthAuthenticated'),
    mediaUpload: routeRateLimitSchema('mediaUpload'),
    mediaRead: routeRateLimitSchema('mediaRead'),
    /** Fallback for every `/comms` route group; a group's own entry overrides it field by field. */
    comms: optionalRouteRateLimitSchema,
    commsWebhooks: optionalRouteRateLimitSchema,
    commsTracking: optionalRouteRateLimitSchema,
    commsUnsubscribe: optionalRouteRateLimitSchema,
  }).default({}),
});

const feedbackGithubSettingsSchema = z.object({
  owner: z.string().optional(),
  repo: z.string().optional(),
  defaultLabels: z.array(z.string()).optional(),
  categoryLabels: z.record(z.string()).optional(),
  severityLabels: z.record(z.string()).optional(),
  assignees: z.array(z.string()).optional(),
});

const feedbackSettingsSchema = z.object({
  /** Org-level kill switch for the in-app feedback feature. Defaults to true (enabled). */
  enabled: z.boolean().optional().default(true),
  /** Optional GitHub-specific settings used by the feedback resolver. */
  github: feedbackGithubSettingsSchema.optional(),
  /**
   * How `ClassifyFeedback` picks a category and severity: `Prompt` (the chat-completion classifier
   * only), `Shadow` (the classifier answers; a decision runs beside it and records whether they
   * agreed) or `Decision` (two Choice questions answer; the classifier runs only when the decision
   * cannot). Case-insensitive; anything else reads as the default, `Decision`. Choices pick the
   * most likely option, so they need no calibration. Env: `MJ_FEEDBACK_DECISION_MODE`.
   */
  decisionMode: z.string().optional().default(process.env.MJ_FEEDBACK_DECISION_MODE || 'Decision'),
});

/**
 * Modes for closed-set calls MJServer owns that a decision model can answer (see `RunDecisionUse` in
 * `@memberjunction/ai-prompts`). Each is `Prompt`, `Shadow` or `Decision`, case-insensitive; anything
 * else reads as that use's default. Feedback classification's mode lives in `feedbackSettings`.
 */
const decisionsSchema = z.object({
  /**
   * The semantic stage of the anchored-comment restricted-field check. Default `Shadow`: switch to
   * `Decision` only once a calibration for `restricted-field-classifier` / `discusses` is fitted on the
   * answering model. Env: `MJ_RESTRICTED_FIELD_CLASSIFIER_DECISION_MODE`.
   */
  restrictedFieldClassifier: z.string().optional().default(process.env.MJ_RESTRICTED_FIELD_CLASSIFIER_DECISION_MODE || 'Shadow'),
  /**
   * A tag keyword whose best match scores just under the match threshold (`TagEngine`'s suggestion
   * band). Default `Shadow`: the keyword is queued for review as before and the decision's answer is
   * recorded. `Decision` applies the tag at a calibrated 0.8 or above, once a `tag-match` / `same`
   * calibration is fitted. Env: `MJ_TAG_MATCH_DECISION_MODE`.
   */
  tagMatch: z.string().optional().default(process.env.MJ_TAG_MATCH_DECISION_MODE || 'Shadow'),
});

/**
 * Who answers human-in-the-loop asks: workflow Human steps that name no provider, and agents' feedback
 * questions. By default the built-in inbox (`MJ: AI Agent Requests`). Set `defaultProvider` to the key a
 * human-task provider registers under (for example `BizAppsTasks`) to send those asks there instead. The
 * provider must declare `CanBeDefault` in its registration; one that does not, or is not loaded, is ignored
 * with an error at startup and asks stay in the inbox. Env: `MJ_HUMAN_TASKS_DEFAULT_PROVIDER`.
 */
const humanTasksSchema = z.object({
  defaultProvider: z.string().optional().default(process.env.MJ_HUMAN_TASKS_DEFAULT_PROVIDER || ''),
});

const magicLinkSchema = z.object({
  /** Master switch for the magic-link feature. When false, routes are not mounted and the auth provider is not registered. */
  enabled: zodBooleanWithTransforms().default(false),
  /**
   * PEM-encoded RS256 private key used to sign session JWTs. May be raw PEM or
   * base64-encoded PEM. If omitted, an ephemeral keypair is generated at startup
   * (dev only — restarting the server invalidates all outstanding sessions).
   */
  rsaPrivateKey: z.string().optional().default(process.env.MJ_MAGIC_LINK_PRIVATE_KEY || ''),
  /** Hours an unredeemed invite link remains valid (hard expiry). Default 72. */
  defaultExpiresInHours: z.coerce.number().optional().default(72),
  /** Hours the minted session JWT remains valid after redemption. No refresh tokens. Default 8. */
  sessionTokenTtlHours: z.coerce.number().optional().default(8),
  /** Name of the restricted Role assigned to redeeming users when an invite does not specify one. */
  restrictedRoleName: z.string().optional().default('Magic Link Baseline'),
  /**
   * Role names (besides Owner) whose members may issue invites via POST /create.
   * Empty (default) means Owner-only — the secure default. The restricted role
   * must never be listed here, or external users could mint their own invites.
   */
  inviteIssuerRoleNames: z.array(z.string()).optional().default([]),
  /**
   * Role names an invite may grant, IN ADDITION to restrictedRoleName (which is
   * always allowed). A caller-supplied roleId is rejected unless its role name is
   * the restricted role or appears here. This is the guard that stops a caller
   * from attaching a privileged role (e.g. Owner) to an external magic-link user.
   */
  grantableRoleNames: z.array(z.string()).optional().default([]),
  /**
   * The internal user whose context provisions magic-link users, matched against `User.Name` then
   * `User.Email` (falls back to `userHandling.contextUserForNewUserCreation`, then to the system
   * user, then to the lowest-ID active Owner).
   */
  contextUserForProvisioning: z.string().optional(),
  /**
   * Guard against bolting an external magic-link role/app onto an EXISTING account
   * that is an Owner or already holds non-restricted ("real") roles. One mistyped
   * recipient email is all it takes to hand a colleague an external role otherwise.
   * `block` (default) refuses to provision onto such accounts; `warn` logs loudly
   * and proceeds. Provisioning onto brand-new or already-external accounts is never
   * affected.
   */
  provisioningGuard: z.enum(['block', 'warn']).optional().default('block'),
  /** CommunicationEngine provider name used to deliver invite emails (e.g. 'SendGrid', 'Microsoft Graph'). When unset, emails are not sent and the redemption link is returned to the caller instead. */
  communicationProvider: z.string().optional(),
  /** From address for invite emails. */
  fromAddress: z.string().optional(),
  /** Audience claim for minted JWTs and the auto-registered magic-link auth provider. */
  audience: z.string().optional().default('mj-magic-link'),
  /** Rate-limit window (ms) for the public /redeem and authenticated /create endpoints. Default 60s. */
  rateLimitWindowMs: z.coerce.number().optional().default(60_000),
  /** Max /redeem attempts per IP per window. Default 20. */
  redeemRateLimitMax: z.coerce.number().optional().default(20),
  /** Max /create requests per IP per window. Default 30. */
  createRateLimitMax: z.coerce.number().optional().default(30),
  /**
   * Base URL of the Explorer instance that redeems land in. When set, GET
   * /magic-link/redeem 302-redirects the browser to `${explorerUrl}/#token=<jwt>`
   * (Explorer's magic-link auth provider reads the fragment). When unset, redeem
   * returns the token as JSON. Append `?format=json` to force JSON regardless.
   */
  explorerUrl: z.string().optional(),
  /**
   * Explicit frontend origins permitted for per-invite `RedirectUrl` targets (in addition to
   * `explorerUrl` and concrete non-wildcard entries in `cors.allowedOrigins`). Wildcard `'*'`
   * entries are always ignored so deployments using the default `cors.allowedOrigins: ['*']`
   * never expose an open redirect carrying session tokens.
   */
  allowedRedirectOrigins: z.array(z.string()).optional(),
  /**
   * Configuration for external anonymous `resource-share` Magic Links scoped to Frozen artifacts.
   * Default-disabled (`enabled: false`) so public redemption & guest share minting stay off unless
   * explicitly opted in.
   */
  artifactGuestSharing: z.object({
    /** Explicit opt-in switch enabling external Frozen artifact guest share links. Default false unless MJ_ARTIFACT_GUEST_SHARING_ENABLED is set truthy. */
    enabled: zodBooleanWithTransforms().default(() => ArtifactGuestSharingEnabledDefault(process.env.MJ_ARTIFACT_GUEST_SHARING_ENABLED)),
    /** Maximum allowed expiration window in hours for newly issued guest share links. Default 720 (30 days). */
    maxExpiresInHours: z.coerce.number().positive().optional().default(720),
    /** Maximum redemption uses permitted per guest share link. Default 100. */
    maxUses: z.coerce.number().int().positive().optional().default(100),
    /** Optional MJ Authorization name checked before issuing an external guest share link. */
    requiredAuthorizationName: z.string().optional(),
    /** Explicit MJ Application name bound onto resource-share invites. Fails closed if not found. */
    applicationName: z.string().optional().default('Chat'),
    /** Explicit MJ Role name bound onto resource-share invites (defaults to magicLink.restrictedRoleName; fails closed if not found). */
    roleName: z.string().optional(),
    /** Explicit MJ Resource Type name bound onto resource-share invites. Fails closed if not found. */
    resourceTypeName: z.string().optional().default('Artifacts'),
  }).optional().default({}),
  /**
   * Configuration for external anonymous `resource-share` Magic Links scoped to `MJ: Meetings`.
   */
  meetingGuestSharing: z.object({
    /** Enables Host/CoHost external meeting Magic Link invitations. Defaults to true. */
    enabled: zodBooleanWithTransforms().optional().default(true),
  }).optional().default({}),
}).passthrough();

/**
 * Public web widget config (plans/realtime/bridges-and-widget/public-web-widget.md).
 * The widget REUSES the magic-link RS256 key + `anonymous-embed` synthesis, so it
 * shares the magic-link `audience`/issuer/JWKS by default — the same auth provider
 * validates both. When `enabled`, the server ensures the magic-link key manager is
 * initialized and the provider registered even if `magicLink.enabled` is false.
 */
const widgetSchema = z.object({
  /** Master switch. When false, the /widget routes are not mounted. */
  enabled: zodBooleanWithTransforms().default(false),
  /**
   * Which signing mechanism the widget reuses. Only `magic-link` is supported today
   * (shares MagicLinkKeyManager + the magic-link auth provider). Recorded so a future
   * dedicated widget key is a config flip, not a code change.
   */
  signingReuse: z.enum(['magic-link']).optional().default('magic-link'),
  /**
   * Audience claim for minted guest JWTs. MUST equal the magic-link audience so the
   * auto-registered `magic-link` auth provider validates widget tokens.
   */
  audience: z.string().optional().default('mj-magic-link'),
  /** Email of the shared Anonymous principal used in guest claims (resolves the synthesized guest user). */
  anonymousEmail: z.string().optional().default('anonymous@magic-link.local'),
  /** Fallback session-token TTL (minutes) when a widget instance does not set its own. */
  defaultSessionTtlMinutes: z.coerce.number().optional().default(15),
  /** Fallback mint rate-limit (per IP per window) when a widget instance does not set its own. */
  defaultRateLimitPerMinute: z.coerce.number().optional().default(30),
  /** Rate-limit window (ms) for the public /widget/session endpoints. Default 60s. */
  rateLimitWindowMs: z.coerce.number().optional().default(60_000),
  /** Server-wide default hard ceiling (minutes) on a voice session when an instance omits one (W4). */
  voiceDefaultMaxSessionMinutes: z.coerce.number().optional().default(10),
  /**
   * The internal user whose context READS widget config at mint time, matched against `User.Name`
   * then `User.Email` (falls back to the system user, then the lowest-ID active Owner).
   */
  contextUserForLookup: z.string().optional(),
  /**
   * Host-identity public keys (PEM), keyed by widget PublicKey, for the `host-identity` auth
   * strategy (D1). The host signs a short-lived RS256 assertion; the mint verifies it against
   * the key here. INTERIM location — production should store the host key per widget instance
   * (a HostPublicKey column on WidgetInstance, pending a migration). When a widget's strategy is
   * HostIdentity and no key is configured here, host mints fail closed.
   */
  hostPublicKeys: z.record(z.string(), z.string()).optional().default({}),
  /**
   * Returning-visitor identity-resolution target (RV4). When a visitor verifies (magic-link upgrade)
   * or a host asserts their identity, their email is resolved to a record `(entityName, recordId)`
   * and prior anonymous memory is merged onto that polymorphic pair. Deployment-configurable so the
   * resolved record need NOT be an MJ User — point it at any entity that carries the visitor's email
   * (e.g. a CRM `Persons` table). Defaults to the core `Users` entity keyed by `Email`.
   */
  identityResolution: z.object({
    entityName: z.string().optional().default('Users'),
    emailField: z.string().optional().default('Email'),
  }).optional(),
}).passthrough();

/**
 * Telephony bridge config (plans/realtime/bridges-and-widget/telephony-vendor-bindings.md).
 * Holds the per-vendor credentials + public stream URL the MJAPI telephony ingress wires onto
 * the already-stubbed native SDK seams. Credentials resolve here from `mj.config.cjs` / env —
 * never inlined in code. When `twilio` is omitted, the Twilio telephony routes are not mounted.
 */
const twilioTelephonySchema = z.object({
  /** Twilio Account SID (`AC…`). */
  accountSid: z.string(),
  /** Account auth token — REST auth (when no API key pair) AND the HMAC key for X-Twilio-Signature verification. */
  authToken: z.string().optional(),
  /** API Key SID (`SK…`) — preferred over the auth token for REST auth when paired with apiKeySecret. */
  apiKeySid: z.string().optional(),
  /** API Key secret — paired with apiKeySid. */
  apiKeySecret: z.string().optional(),
  /** The publicly reachable `wss://…/telephony/twilio/media` URL Twilio's <Connect><Stream> connects to. */
  streamPublicUrl: z.string(),
  /**
   * Reserved; currently unused. The Media-Streams websocket is authenticated by a per-call token MJ mints and
   * embeds in the TwiML (`<Parameter name="mjToken">`), and webhooks by `X-Twilio-Signature`.
   */
  webhookSigningSecret: z.string().optional(),
  /**
   * URL Twilio posts outbound-call lifecycle events to. Defaults to `<public URL>/telephony/twilio/status`, the
   * route that ends the bridge session when a call is busy / unanswered / failed / completed.
   */
  statusCallbackUrl: z.string().optional(),
  /** URL Twilio posts the async answering-machine verdict to. Defaults to `<public URL>/telephony/twilio/amd`. */
  amdStatusCallbackUrl: z.string().optional(),
  /** What to do when a machine or fax answers an outbound call: `hangup` (default) ends it, `continue` only logs the verdict. */
  onMachine: z.enum(['hangup', 'continue']).optional(),
}).passthrough();

/**
 * Vonage Voice + WebSocket-media telephony binding. Voice-API auth is application-scoped
 * (application id + RSA private key) with an optional account API key pair for key-scoped ops;
 * signatureSecret is the HMAC key for signed-request `sig` AND HS256 webhook-JWT verification.
 * When `vonage` is omitted, the Vonage telephony routes are not mounted.
 */
const vonageTelephonySchema = z.object({
  /** Vonage Application ID (UUID) — the JWT-auth identity for the Voice API. */
  applicationId: z.string().optional(),
  /** The application's RSA private key (PEM) used to sign Voice-API JWTs. */
  privateKey: z.string().optional(),
  /** Account API key — used for key-scoped operations when no application credential pair is supplied. */
  apiKey: z.string().optional(),
  /** Account API secret — paired with apiKey. */
  apiSecret: z.string().optional(),
  /** The publicly reachable `wss://…/telephony/vonage/media` URL the call's connect NCCO opens. */
  mediaPublicUrl: z.string(),
  /** Vonage account signature secret — HMAC key for signed-request `sig` AND HS256 webhook-JWT verification. */
  signatureSecret: z.string().optional(),
  /**
   * Event-webhook URL Vonage posts call lifecycle events to (passed on outbound createCall). Defaults to
   * `<public URL>/telephony/vonage/event`, the route that ends the bridge session when a call is busy /
   * unanswered / failed / completed.
   */
  eventUrl: z.string().optional(),
  /** What to do when a machine answers an outbound call — Vonage's `machine_detection`: `hangup` (default) or `continue`. */
  onMachine: z.enum(['hangup', 'continue']).optional(),
}).passthrough();

/**
 * RingCentral telephony binding: **SIP device credentials** for the headless softphone (the
 * `ringcentral-softphone` SIP/RTP path — the only RingCentral product that carries bidirectional call
 * audio; the WebSocket "Call Streaming" product is receive-only). These come from a RingCentral
 * "Other Phone" (BYO-device) registration's SIP info, resolved here from `mj.config.cjs` / env — never
 * inlined. When `ringcentral` is omitted, the RingCentral softphone is not started.
 *
 * Unlike Twilio/Vonage, there is NO public HTTP webhook or media WSS: the softphone is an outbound SIP
 * registration that receives inbound INVITEs directly over its own SIP/TLS connection. So this block has
 * no signing secret or public URL — just the SIP device creds + codec.
 */
const ringcentralTelephonySchema = z.object({
  /** SIP domain (e.g. `sip.ringcentral.com`). */
  sipDomain: z.string(),
  /** SIP outbound proxy (`host:port`, e.g. `sip10.ringcentral.com:5096`). */
  sipOutboundProxy: z.string(),
  /** SIP auth username (the device's phone number / extension). */
  sipUsername: z.string(),
  /** SIP auth password (resolved upstream — never inlined). */
  sipPassword: z.string(),
  /** SIP authorization id (the device's RingCentral authorization id). */
  sipAuthorizationId: z.string(),
  /** Codec to negotiate. Defaults to `OPUS/16000` (clean wideband PCM16 — the least-friction realtime path). */
  codec: z.enum(['OPUS/16000', 'OPUS/48000/2', 'PCMU/8000']).optional(),
  /** Skip TLS cert validation (sandbox/test only — never in production). */
  ignoreTlsCertErrors: zodBooleanWithTransforms().optional().default(false),
}).passthrough();

/**
 * Teams meetings bridge config (plans/realtime/bridges-and-widget/meeting-vendor-bindings-teams-slack.md M1).
 * Holds the bot credentials + Graph webhook shared secret + ACS audio rate the MJAPI meetings ingress wires
 * onto the Teams binding seams. Credentials resolve here from `mj.config.cjs` / env — never inlined in code.
 * When `teams` is omitted (or disabled), the Teams meetings routes are not mounted.
 */
const teamsMeetingsSchema = z.object({
  /** Master switch for the Teams meetings ingress. */
  enabled: zodBooleanWithTransforms().default(false),
  /** The bot's Azure AD application (client) id (resolved upstream; carried for diagnostics). */
  appId: z.string().optional(),
  /** The Azure tenant id the bot operates in. */
  tenantId: z.string().optional(),
  /** A pre-resolved OAuth bearer / application token for the bot's Graph calls (resolved upstream — never inline). */
  botAccessToken: z.string().optional(),
  /** The shared secret set as `clientState` on the Graph subscription; gates the change-notification webhook. */
  notificationClientState: z.string().optional(),
  /** The ACS application-hosted-media PCM sample rate (Hz) the audio plane negotiates. Defaults to 16000. */
  acsSampleRate: z.coerce.number().optional().default(16000),
  /** The realtime model's PCM16 sample rate (Hz) the binding resamples to/from. Defaults to 16000. */
  modelSampleRate: z.coerce.number().optional().default(16000),
}).passthrough();

/**
 * LiveKit SIP binding: phone calls carried by a SIP trunk and landed in a LiveKit room (every conversation lives in a room;
 * the carrier is only the pipe). LiveKit credentials default to the `LIVEKIT_URL` / `LIVEKIT_API_KEY` /
 * `LIVEKIT_API_SECRET` env vars the Meet room already uses. When `livekitSip` is omitted, the LiveKit SIP webhook is not mounted.
 * Point a LiveKit project webhook at `<public URL>/telephony/livekit-sip/webhook` (the signature is verified with the API secret).
 */
const livekitSipTelephonySchema = z.object({
  /** LiveKit server URL (`wss://…`). Defaults to `LIVEKIT_URL`. */
  serverUrl: z.string().optional(),
  /** LiveKit API key. Defaults to `LIVEKIT_API_KEY`. */
  apiKey: z.string().optional(),
  /** LiveKit API secret (resolved upstream — never inlined). Defaults to `LIVEKIT_API_SECRET`. */
  apiSecret: z.string().optional(),
  /** Inbound calls land in a room whose name starts with this. Defaults to `call-`. */
  roomPrefix: z.string().optional(),
  /** The numbers (E.164) this deployment answers. Each routes to the agent identity registered for it (on the LiveKit provider). */
  numbers: z.array(z.string()).optional(),
  /** The LiveKit inbound trunk id, when created by hand. */
  inboundTrunkId: z.string().optional(),
  /** The LiveKit OUTBOUND trunk used to dial out (outbound calls, fallback legs, transfers to a number). Dialing out is off without it. */
  outboundTrunkId: z.string().optional(),
  /** The caller ID presented on calls dialed out through the outbound trunk. */
  outboundFromNumber: z.string().optional(),
  /** Create the inbound trunk and dispatch rule at startup when missing (idempotent). Defaults to false. */
  autoProvision: zodBooleanWithTransforms().optional().default(false),
  /** Source addresses the inbound trunk accepts calls from (the carrier's SIP signalling addresses). Used when provisioning. */
  allowedAddresses: z.array(z.string()).optional(),
  /** The carrier behind the trunk, for configuration checks only (no carrier API is called). */
  carrier: z
    .object({
      type: z.literal('twilio-elastic-sip'),
      /** The LiveKit SIP URI the Twilio trunk's origination URI points at, e.g. `sip:<project>.sip.livekit.cloud`. */
      originationUri: z.string().optional(),
      /** The trunk's Termination SIP URI on Twilio (`<name>.pstn.twilio.com`). Needed only when dialing out. */
      terminationUri: z.string().optional(),
      /** How Twilio authenticates LiveKit's outbound requests. */
      terminationAuth: z.enum(['credential-list', 'ip-acl']).optional(),
      /** The Twilio numbers associated with the trunk (E.164). */
      numbers: z.array(z.string()).optional(),
    })
    .optional(),
}).passthrough();

/**
 * Outbound-call policy applied to every `PlaceTwilioCall` / `PlaceVonageCall` / `PlaceRingCentralCall`
 * mutation, on top of the caller's right to run the agent. Defaults are deliberately conservative.
 * The rate limiter is in-memory and therefore PER PROCESS: with N MJAPI instances a user can place up to
 * N × `maxCallsPerUserPerHour` calls.
 */
const outboundTelephonySchema = z.object({
  /** Destination prefixes a call may go to (E.164, e.g. `+1`). An empty list refuses every destination. Defaults to `['+1']`. */
  allowedPrefixes: z.array(z.string()).optional().default(['+1']),
  /**
   * Destination prefixes that are always refused, even when an allowed prefix matches. Deliberately has NO default
   * here: when omitted, `@memberjunction/telephony-adapters` applies its own `DEFAULT_BLOCKED_PREFIXES` (NANP
   * premium-rate plus the Caribbean +1 countries abused for toll fraud), so the list lives in exactly one place.
   * Setting this REPLACES that list.
   */
  blockedPrefixes: z.array(z.string()).optional(),
  /** Max outbound calls one user may place per rolling hour (per process). Defaults to 20. */
  maxCallsPerUserPerHour: z.coerce.number().int().positive().optional().default(20),
}).passthrough();

const telephonySchema = z.object({
  /** Master switch. When false (or when no vendor block is present), telephony routes are not mounted. */
  enabled: zodBooleanWithTransforms().default(false),
  /**
   * Email of the user INBOUND calls run as. A caller is an anonymous member of the public, so the call needs a
   * principal to create its agent session and run the agent. Point this at a DEDICATED LEAST-PRIVILEGE user.
   * There is deliberately no fallback: if unset, unknown, inactive, or the system user, inbound calls are
   * rejected with a polite message and the rejection is logged. Applies to Twilio, Vonage and RingCentral.
   */
  inboundRunAsUserEmail: z.string().optional(),
  /** Maximum length of one phone call, in seconds. The bridge session is stopped (and the call hung up) at the cap. Defaults to 1800. */
  maxCallSeconds: z.coerce.number().int().positive().optional().default(1800),
  /**
   * Most phone calls (every carrier together, both directions) the server carries at once. Past it an inbound
   * caller hears "all agents are busy" and an outbound request is refused. Keep it at or below the realtime
   * model plan's concurrent-session limit. Defaults to 25.
   */
  maxConcurrentCalls: z.coerce.number().int().positive().optional().default(25),
  /** Outbound destination policy + per-user rate limit (see {@link outboundTelephonySchema}). */
  outbound: outboundTelephonySchema.optional().default({}),
  /**
   * The places the agent may hand a live call to, by name (the agent names a target, never a number, an email or an agent
   * id). `kind` is `number` (the default; a phone number), `user` (a person at an Explorer console, who may accept or
   * decline; `userEmail`, optional `fallbackNumber` the room dials if they do not take it) or `agent` (another MJ AI agent,
   * by `agentName`). `user` and `agent` targets work on calls that live in a LiveKit room; a carrier call can only transfer to
   * a `number`. Every number is validated at startup against the outbound allow/block lists; an invalid entry is dropped
   * and logged. Empty (the default) means the agent cannot hand calls over at all.
   */
  transferTargets: z
    .array(
      z.object({
        name: z.string().min(1),
        kind: z.enum(['number', 'user', 'agent']).optional(),
        number: z.string().optional(),
        userEmail: z.string().optional(),
        fallbackNumber: z.string().optional(),
        agentName: z.string().optional(),
        description: z.string().optional(),
      }),
    )
    .optional()
    .default([]),
  /** Twilio Programmable Voice + Media Streams binding. */
  twilio: twilioTelephonySchema.optional(),
  /** Vonage Voice + WebSocket-media binding. */
  vonage: vonageTelephonySchema.optional(),
  /** RingCentral Call Control + media-stream binding. */
  ringcentral: ringcentralTelephonySchema.optional(),
  /** LiveKit SIP binding: phone calls carried by a SIP trunk, landed in a LiveKit room. */
  livekitSip: livekitSipTelephonySchema.optional(),
  /** Microsoft Teams meetings (Graph cloud-communications + ACS application-hosted media) binding. */
  teams: teamsMeetingsSchema.optional(),
}).passthrough();

/**
 * Mid-session identity verification for realtime sessions (see `src/realtimeSessions/README.md`).
 *
 * A person talking to an agent proves they control an email address WITHOUT leaving the conversation:
 * the server emails a one-time link plus a short code, records the verification on the session, extends
 * the session's limits, and tells the live session through a session event. The session's principal is
 * never changed.
 *
 * Off by default: nothing is emailed and `/realtime/verify` is not mounted until `enabled` is true AND a
 * `communicationProvider` is configured. Policy set here is the BASE layer; the config cascade
 * (`channels.config.IdentityVerification`) snapshotted onto each session at mint overrides it per knob.
 */
export const IdentityVerificationConfigSchema = z.object({
  /** Master switch. When false the verify routes are not mounted and the GraphQL operations refuse. */
  enabled: zodBooleanWithTransforms().default(false),
  /**
   * CommunicationEngine provider that delivers verification email (e.g. 'SendGrid', 'Microsoft Graph').
   * At least one of `communicationProvider` or `smsCommunicationProvider` must be configured when `enabled` is true;
   * email operations fail closed with `verification_unavailable` when this is unset.
   */
  communicationProvider: z.string().optional(),
  /** From address of the verification email. */
  fromAddress: z.string().optional(),
  /**
   * Optional CommunicationEngine provider that delivers verification SMS messages (e.g. 'Twilio').
   * `SendSms` calls `CommunicationEngine.SendSingleMessage(smsCommunicationProvider, 'SMS', message)`,
   * so the configured provider MUST have a message type named exactly `'SMS'`. Either this or
   * `communicationProvider` enables verification; SMS operations fail closed when this is unset.
   */
  smsCommunicationProvider: z.string().optional(),
  /** Optional sender phone number / messaging service ID for verification SMS messages. */
  smsFromNumber: z.string().optional(),
  /**
   * Server-only secret the typed verification code is HMAC'd under before it is stored on the session
   * (at least 16 characters; 32+ random characters recommended). REQUIRED: without it verification is
   * unavailable, because a session's owner can read their own session row and a bare hash of a six-digit
   * code can be reversed offline. Never exposed to clients. Rotating it voids pending verifications only.
   */
  hmacSecret: z.string().optional().default(process.env.MJ_REALTIME_VERIFICATION_SECRET || ''),
  /**
   * `send` (default) delivers the email. `dry-run` builds and logs the message through the communication
   * provider WITHOUT delivering it — for rehearsal and integration environments, where a test reads the
   * emailed link and code from the `MJ: Communication Logs` row. Never use `dry-run` in production: the
   * Communication Log then holds live credentials and no one is emailed.
   */
  deliveryMode: z.enum(['send', 'dry-run']).optional().default('send'),
  /**
   * Base URL verification links are built from (`<publicBaseUrl>/realtime/verify/<token>`). Defaults to the
   * server's `publicUrl`, or `baseUrl:graphqlPort` when that is unset — the same derivation magic links use.
   * Validated when `enabled: true` (must be `https:`, or `http:` for local loopback `localhost`/`127.0.0.1`/`[::1]`
   * only); an invalid URL logs an error and treats verification as unavailable rather than aborting startup.
   */
  publicBaseUrl: z.string().optional(),
  /**
   * The internal user the server acts as to read/write the session, send the email and write the audit
   * row, matched against `User.Name` then `User.Email` (falls back to the system user, then the lowest-ID
   * active Owner). The verify link is public, so it has no caller identity of its own.
   */
  contextUserForVerification: z.string().optional(),
  /** Base policy layer; each knob here is overridden by the per-session cascade layer. */
  policy: z.object({
    requireBusinessDomain: z.boolean().optional(),
    blockedDomains: z.array(z.string()).optional(),
    consumerDomains: z.array(z.string()).optional(),
    linkTtlMinutes: z.coerce.number().optional(),
    maxSendsPerSession: z.coerce.number().optional(),
    maxCodeAttempts: z.coerce.number().optional(),
    unverifiedMaxSeconds: z.coerce.number().optional(),
    verifiedMaxSeconds: z.coerce.number().optional(),
  }).optional().default({}),
  /** Send-side and attempt-side limits (per instance, in memory; per-session limits are persisted and exact). */
  rateLimits: z.object({
    /** Window (ms) for the three send limits. Default 1 hour. */
    sendWindowMs: z.coerce.number().optional().default(3_600_000),
    /** Verification emails per client IP per window. Default 10. 0 disables. */
    perIpSends: z.coerce.number().optional().default(10),
    /** Verification emails per recipient domain per window. Default 30. 0 disables. */
    perEmailDomainSends: z.coerce.number().optional().default(30),
    /** Verification emails per recipient address per window — stops the feature being used to mail-bomb one inbox. Default 3. 0 disables. */
    perEmailSends: z.coerce.number().optional().default(3),
    /** Window (ms) for code attempts. Default 10 minutes. */
    codeAttemptWindowMs: z.coerce.number().optional().default(600_000),
    /** Code submissions per session per window. Default 10. 0 disables. */
    perSessionCodeAttempts: z.coerce.number().optional().default(10),
    /** Window (ms) of the public `/realtime/verify` route limiter. Positive integer up to 2,147,483,647 ms. Default 60s. */
    redeemWindowMs: z.coerce.number().int().min(1).max(2_147_483_647).optional().default(60_000),
    /** `/realtime/verify` requests per IP per window. Positive integer (cannot be disabled with 0). Default 30. */
    redeemPerIp: z.coerce.number().int().min(1).optional().default(30),
  }).optional().default({}),
}).passthrough();

/**
 * Remote browsers a TEXT conversation opens (`<mj-conversation-chat-area [AllowRemoteBrowser]>`), whose
 * agents drive them through the `browser_*` tools. Realtime calls' browsers are not affected.
 *
 * Off by default: until `enabled` is true, every remote-browser operation on a conversation is refused,
 * since each browser is a server Chromium process or a billed hosted session.
 */
const conversationBrowserSchema = z.object({
  /** Master switch. When false, no conversation can open a browser. */
  enabled: zodBooleanWithTransforms().default(false),
  /** Also let anonymous principals (public widget guests, anonymous magic links) open one. */
  allowAnonymous: zodBooleanWithTransforms().default(false),
  /** Most conversation browsers one user (or one anonymous guest) may hold at once. Default 2. */
  maxPerUser: z.coerce.number().int().positive().optional().default(2),
  /**
   * Most conversation browsers all anonymous guests together may hold at once, since a guest can start a
   * new guest scope cheaply (limited only by the per-IP rate limit). Applies only with `allowAnonymous`. Default 4.
   */
  maxAnonymousTotal: z.coerce.number().int().positive().optional().default(4),
  /**
   * Minutes unused after which a conversation browser is ended (a reloaded or closed tab never ends its own).
   * Used means an agent or the user acts on it, or its open drawer polls for a snapshot; a drawer showing a
   * pushed screencast with nothing else happening counts as unused. Default 15.
   */
  idleMinutes: z.coerce.number().positive().optional().default(15),
  /**
   * Private hosts a conversation browser may still reach, as `host` or `host:port` (e.g. `localhost:4200`).
   * Every other loopback, link-local or private-network HOSTNAME is refused (private IPv4 and IPv6 ranges,
   * `localhost`, names under `.local`, `.localdomain`, `.internal`, `.intranet`, `.lan`, `.corp`, `.home`,
   * `.home.arpa`, `.private` and `.svc`, and the Docker, Kubernetes and cloud-metadata names), including where
   * a main-frame redirect lands, and in popups the page opens. This is a best-effort hostname check. Gets through: a public name that resolves to a
   * private address, WebSockets, service-worker fetches, an iframe whose source redirects to a private
   * host, redirects of the page's own requests, and the redirect request itself (only where it lands is
   * refused). For real isolation, run the browsers under network egress rules. Default none.
   */
  allowedPrivateHosts: z.array(z.string()).optional().default([]),
}).passthrough();

const realtimeSchema = z.object({
  /** Master switch. When false, the WebRTC SDP broker router is not mounted. Defaults to true. */
  enabled: zodBooleanWithTransforms().default(true),
  /** Mid-session identity verification (off by default). */
  identityVerification: IdentityVerificationConfigSchema.optional().default({}),
  /**
   * Seconds a client-direct call's recording waits for missing shards after its terminal signal before it
   * is assembled anyway as `Partial` (gaps become silence). Defaults to 90.
   */
  recordingAssemblyGraceSeconds: z.coerce.number().positive().optional().default(90),
  /** Remote browsers that text conversations open (off by default). */
  conversationBrowser: conversationBrowserSchema.optional().default({}),
}).passthrough();

const devAuthSchema = z.object({
  /** Master switch for local-only development JWT auth (`MJ_DEV_AUTH_ENABLED=true`). Forbidden when NODE_ENV=production. */
  enabled: zodBooleanWithTransforms().default(false),
  /** Optional default email for `/auth/dev-login` when no email is specified in the request body. */
  defaultEmail: z.string().optional(),
}).passthrough();

const limitsScopeBudgetSchema = z.object({
  maxCostUsd: z.number().nonnegative().nullable().optional(),
  MaxCostUsd: z.number().nonnegative().nullable().optional(),
  maxWallClockMs: z.number().int().positive().nullable().optional(),
  MaxWallClockMs: z.number().int().positive().nullable().optional(),
}).passthrough();

const limitsRunScopeBudgetSchema = limitsScopeBudgetSchema.extend({
  maxTokens: z.number().int().positive().nullable().optional(),
  MaxTokens: z.number().int().positive().nullable().optional(),
}).passthrough();

const limitsUserDailyScopeBudgetSchema = limitsScopeBudgetSchema.extend({
  dayBoundaryTimezone: z.string().min(1).optional(),
  DayBoundaryTimezone: z.string().min(1).optional(),
}).passthrough();

const limitsBudgetsSchema = z.object({
  perRun: limitsRunScopeBudgetSchema.optional(),
  PerRun: limitsRunScopeBudgetSchema.optional(),
  perRoutine: limitsScopeBudgetSchema.optional(),
  PerRoutine: limitsScopeBudgetSchema.optional(),
  perUserPerDay: limitsUserDailyScopeBudgetSchema.optional(),
  PerUserPerDay: limitsUserDailyScopeBudgetSchema.optional(),
  countPausedTimeTowardsWallClock: z.boolean().optional(),
  CountPausedTimeTowardsWallClock: z.boolean().optional(),
  allowedInFlightOvershootUsd: z.number().nonnegative().optional(),
  AllowedInFlightOvershootUsd: z.number().nonnegative().optional(),
  allowedInFlightOvershootMs: z.number().nonnegative().optional(),
  AllowedInFlightOvershootMs: z.number().nonnegative().optional(),
}).passthrough();

const limitsProgressDetectorSchema = z.object({
  enabled: z.boolean().optional(),
  Enabled: z.boolean().optional(),
  windowSize: z.number().int().positive().optional(),
  WindowSize: z.number().int().positive().optional(),
  minIterationsBeforeCheck: z.number().int().positive().optional(),
  MinIterationsBeforeCheck: z.number().int().positive().optional(),
  duplicateStepRatioThreshold: z.number().min(0).max(1).optional(),
  DuplicateStepRatioThreshold: z.number().min(0).max(1).optional(),
  noPayloadDeltaWindowCount: z.number().int().positive().optional(),
  NoPayloadDeltaWindowCount: z.number().int().positive().optional(),
  repeatingErrorWindowCount: z.number().int().positive().optional(),
  RepeatingErrorWindowCount: z.number().int().positive().optional(),
  ambiguityLowScoreThreshold: z.number().min(0).max(1).optional(),
  AmbiguityLowScoreThreshold: z.number().min(0).max(1).optional(),
  ambiguityHighScoreThreshold: z.number().min(0).max(1).optional(),
  AmbiguityHighScoreThreshold: z.number().min(0).max(1).optional(),
  fastJudgeEnabled: z.boolean().optional(),
  FastJudgeEnabled: z.boolean().optional(),
  fastJudgeTimeoutMs: z.number().int().positive().optional(),
  FastJudgeTimeoutMs: z.number().int().positive().optional(),
  fastJudgeMinIntervalIterations: z.number().int().positive().optional(),
  FastJudgeMinIntervalIterations: z.number().int().positive().optional(),
  fastJudgeMaxInputChars: z.number().int().positive().optional(),
  FastJudgeMaxInputChars: z.number().int().positive().optional(),
  fastJudgeFailureFallback: z.enum(['ContinueWithWarning', 'PauseForHuman']).optional(),
  FastJudgeFailureFallback: z.enum(['ContinueWithWarning', 'PauseForHuman']).optional(),
}).passthrough();

const limitsResourceGuardsSchema = z.object({
  maxViewRows: z.number().int().nonnegative().safe().optional(),
  MaxViewRows: z.number().int().nonnegative().safe().optional(),
  maxQueryRows: z.number().int().nonnegative().safe().optional(),
  MaxQueryRows: z.number().int().nonnegative().safe().optional(),
  maxResultBytes: z.number().int().nonnegative().safe().optional(),
  MaxResultBytes: z.number().int().nonnegative().safe().optional(),
  maxBatchItems: z.number().int().nonnegative().safe().optional(),
  MaxBatchItems: z.number().int().nonnegative().safe().optional(),
  maxBatchBytes: z.number().int().nonnegative().safe().optional(),
  MaxBatchBytes: z.number().int().nonnegative().safe().optional(),
  maxVectorBatchSize: z.number().int().positive().safe().optional(),
  MaxVectorBatchSize: z.number().int().positive().safe().optional(),
  maxValidationRetries: z.number().int().positive().optional(),
  MaxValidationRetries: z.number().int().positive().optional(),
  maxConsecutiveFailedSteps: z.number().int().positive().optional(),
  MaxConsecutiveFailedSteps: z.number().int().positive().optional(),
  maxConsecutiveUnproductiveRetries: z.number().int().positive().optional(),
  MaxConsecutiveUnproductiveRetries: z.number().int().positive().optional(),
  maxRepeatedFailingStep: z.number().int().positive().optional(),
  MaxRepeatedFailingStep: z.number().int().positive().optional(),
  maxConsecutiveReadToolPreemptions: z.number().int().positive().optional(),
  MaxConsecutiveReadToolPreemptions: z.number().int().positive().optional(),
  finalPayloadValidationMaxRetries: z.number().int().positive().optional(),
  FinalPayloadValidationMaxRetries: z.number().int().positive().optional(),
  maxRunChainLength: z.number().int().positive().optional(),
  MaxRunChainLength: z.number().int().positive().optional(),
  maxAgentRunTreeDepth: z.number().int().positive().optional(),
  MaxAgentRunTreeDepth: z.number().int().positive().optional(),
  maxHandoffHops: z.number().int().positive().optional(),
  MaxHandoffHops: z.number().int().positive().optional(),
  maxSubAgentConsultRounds: z.number().int().positive().optional(),
  MaxSubAgentConsultRounds: z.number().int().positive().optional(),
  maxDecisionRequestsPerTurn: z.number().int().positive().optional(),
  MaxDecisionRequestsPerTurn: z.number().int().positive().optional(),
  maxDecisionCallsPerTurn: z.number().int().positive().optional(),
  MaxDecisionCallsPerTurn: z.number().int().positive().optional(),
  maxConversationToolCallsPerTurn: z.number().int().positive().optional(),
  MaxConversationToolCallsPerTurn: z.number().int().positive().optional(),
  maxSettlementRetryPasses: z.number().int().positive().optional(),
  MaxSettlementRetryPasses: z.number().int().positive().optional(),
  maxReinvokeDepth: z.number().int().positive().optional(),
  MaxReinvokeDepth: z.number().int().positive().optional(),
  maxProviderRaiseAttempts: z.number().int().positive().optional(),
  MaxProviderRaiseAttempts: z.number().int().positive().optional(),
  maxHumanRequestRaiseAttempts: z.number().int().positive().optional(),
  MaxHumanRequestRaiseAttempts: z.number().int().positive().optional(),
  clientToolTimeoutMs: z.number().int().positive().optional(),
  ClientToolTimeoutMs: z.number().int().positive().optional(),
  pipelineDeadlineMs: z.number().int().positive().optional(),
  PipelineDeadlineMs: z.number().int().positive().optional(),
  maxPipelineStages: z.number().int().positive().optional(),
  MaxPipelineStages: z.number().int().positive().optional(),
  maxMapElements: z.number().int().positive().optional(),
  MaxMapElements: z.number().int().positive().optional(),
  maxLoopConcurrency: z.number().int().positive().optional(),
  MaxLoopConcurrency: z.number().int().positive().optional(),
  maxRealtimeConsecutiveAgentTurns: z.number().int().positive().optional(),
  MaxRealtimeConsecutiveAgentTurns: z.number().int().positive().optional(),
}).passthrough();

const limitsTuningSchema = z.object({
  maxPerAgentCacheEntries: z.number().int().positive().optional(),
  MaxPerAgentCacheEntries: z.number().int().positive().optional(),
  maxClientToolSessions: z.number().int().positive().optional(),
  MaxClientToolSessions: z.number().int().positive().optional(),
  maxToolsPerSession: z.number().int().positive().optional(),
  MaxToolsPerSession: z.number().int().positive().optional(),
  compactionDefaultContextTokens: z.number().int().positive().optional(),
  CompactionDefaultContextTokens: z.number().int().positive().optional(),
  compactionDefaultTriggerPercent: z.number().int().positive().optional(),
  CompactionDefaultTriggerPercent: z.number().int().positive().optional(),
  compactionDefaultTargetPercent: z.number().int().positive().optional(),
  CompactionDefaultTargetPercent: z.number().int().positive().optional(),
  compactionMinGainTokens: z.number().int().positive().optional(),
  CompactionMinGainTokens: z.number().int().positive().optional(),
  compactionMinMessages: z.number().int().positive().optional(),
  CompactionMinMessages: z.number().int().positive().optional(),
  compactionMaxDeltaMessageChars: z.number().int().positive().optional(),
  CompactionMaxDeltaMessageChars: z.number().int().positive().optional(),
  maxSkillDecisionCandidates: z.number().int().positive().optional(),
  MaxSkillDecisionCandidates: z.number().int().positive().optional(),
  maxHandoffCandidates: z.number().int().positive().optional(),
  MaxHandoffCandidates: z.number().int().positive().optional(),
  queryCacheDefaultMaxSize: z.number().int().positive().optional(),
  QueryCacheDefaultMaxSize: z.number().int().positive().optional(),
  queryCacheDefaultTtlMinutes: z.number().int().positive().optional(),
  QueryCacheDefaultTtlMinutes: z.number().int().positive().optional(),
  scratchpadMaxTasks: z.number().int().positive().optional(),
  ScratchpadMaxTasks: z.number().int().positive().optional(),
  decisionsMaxItems: z.number().int().positive().optional(),
  DecisionsMaxItems: z.number().int().positive().optional(),
  maxInitialArtifactOperations: z.number().int().positive().optional(),
  MaxInitialArtifactOperations: z.number().int().positive().optional(),
  maxDirectInIds: z.number().int().positive().optional(),
  MaxDirectInIds: z.number().int().positive().optional(),
  maxAgentsOfferedInDraft: z.number().int().positive().optional(),
  MaxAgentsOfferedInDraft: z.number().int().positive().optional(),
  maxStepsPerSignal: z.number().int().positive().optional(),
  MaxStepsPerSignal: z.number().int().positive().optional(),
  queryApprovalRecordingWaitMs: z.number().int().positive().optional(),
  QueryApprovalRecordingWaitMs: z.number().int().positive().optional(),
}).passthrough();

/**
 * Optional `limits` block in `mj.config.cjs` providing Tier 2 (`MjConfig`) overrides for
 * `LimitsConfigResolver` (`@memberjunction/core`). When omitted, `LimitsConfigResolver` falls
 * back to `DEFAULT_MJ_LIMITS_CONFIG` (`CODE_FALLBACK_LIMITS`).
 */
export const LimitsConfigSchema = z.object({
  agentChannelConsecutiveTurns: z.number().int().positive().optional(),
  AgentChannelConsecutiveTurns: z.number().int().positive().optional(),
  agentChannelWakesPerHour: z.number().int().positive().optional(),
  AgentChannelWakesPerHour: z.number().int().positive().optional(),
  agentAbsoluteIterations: z.number().int().positive().optional(),
  AgentAbsoluteIterations: z.number().int().positive().optional(),
  maxTasksPerAgentGraph: z.number().int().positive().optional(),
  MaxTasksPerAgentGraph: z.number().int().positive().optional(),
  whileLoopMaxIterations: z.number().int().positive().optional(),
  WhileLoopMaxIterations: z.number().int().positive().optional(),
  forEachMaxIterations: z.number().int().positive().optional(),
  ForEachMaxIterations: z.number().int().positive().optional(),
  maxTasksPerGraph: z.number().int().positive().optional(),
  MaxTasksPerGraph: z.number().int().positive().optional(),
  briefingContributorTimeoutMs: z.number().int().positive().optional(),
  BriefingContributorTimeoutMs: z.number().int().positive().optional(),
  briefingMaxContributorChars: z.number().int().positive().optional(),
  BriefingMaxContributorChars: z.number().int().positive().optional(),
  budgets: limitsBudgetsSchema.optional(),
  Budgets: limitsBudgetsSchema.optional(),
  progressDetector: limitsProgressDetectorSchema.optional(),
  ProgressDetector: limitsProgressDetectorSchema.optional(),
  resourceGuards: limitsResourceGuardsSchema.optional(),
  ResourceGuards: limitsResourceGuardsSchema.optional(),
  tuning: limitsTuningSchema.optional(),
  Tuning: limitsTuningSchema.optional(),
}).passthrough();

const configInfoSchema = z.object({
  graphqlQueryLimits: z.object({
    MaxDepth: z.number().int().positive().optional(),
    MaxAliases: z.number().int().nonnegative().optional(),
  }).optional(),
  usage: z.object({
    DailyRecipients: z.number().int().positive().default(100), // Allow individual correspondence while bounding bulk delivery.
    DailyCostUsd: z.number().finite().positive().default(10), // Bound daily direct model spend when no lower budget applies.
    EstimatedCostUsd: z.number().finite().positive().default(0.1), // Reserve a share for calls lacking a vendor estimate.
    RequireRedis: z.boolean().default(false),
    AllowedDomains: z.array(z.string().trim().min(1)).default([]),
    AllowedRecipients: z.array(z.string().trim().min(1)).default([]),
  }).optional().default({}),
  userHandling: userHandlingInfoSchema,
  userImpersonation: UserImpersonationConfigSchema.optional().default({}),
  bulkEdit: z.object({ previewTokenSecret: z.string().optional().default(process.env.MJ_BULK_EDIT_PREVIEW_SECRET || '') }).optional().default({}),
  magicLink: magicLinkSchema.optional().default({}),
  devAuth: devAuthSchema.optional().default({}),
  widget: widgetSchema.optional().default({}),
  telephony: telephonySchema.optional().default({}),
  realtime: realtimeSchema.optional().default({}),
  engagementBeacon: EngagementBeaconSchema.optional().default({}),
  clientVersionPolicy: ClientVersionPolicyConfigSchema.optional().default({}),
  externalOpsSurface: ExternalOpsSurfaceConfigSchema.optional().default({}),
  databaseSettings: databaseSettingsInfoSchema,
  viewingSystem: viewingSystemInfoSchema.optional(),
  restApiOptions: restApiOptionsSchema.optional().default({}),
  sqlLogging: sqlLoggingSchema.optional(),
  authProviders: z.array(authProviderSchema).optional(),
  componentRegistries: z.array(componentRegistrySchema).optional(),
  scheduledJobs: scheduledJobsSchema.optional().default({}),
  eventLoopMonitor: eventLoopMonitorSchema.optional().default({}),
  notifications: notificationsSchema.optional().default({}),
  agentSessions: AgentSessionsSchema.optional().default({}),
  agentRunWatchdog: AgentRunWatchdogSchema.optional().default({}),
  conversationDetailReconciler: ConversationDetailReconcilerSchema.optional().default({}),
  integrationSyncWorker: integrationSyncWorkerSchema.optional().default({}),
  taskGraphDispatcher: TaskGraphDispatcherSchema.optional().default({}),
  workQueue: WorkQueueSchema.optional().default({}),
  telemetry: telemetrySchema.optional().default({}),
  queryDialects: queryDialectSchema.optional().default({}),
  multiTenancy: multiTenancySchema.optional().default({}),
  serverExtensions: z.array(ServerExtensionSchema).optional().default([]),
  cacheSettings: CacheSettingsSchema.optional().default({}),
  loggingSettings: loggingSettingsSchema.optional().default({}),
  aiPromptRuns: aiPromptRunsSchema.optional(),
  feedbackSettings: feedbackSettingsSchema.optional().default({}),
  decisions: decisionsSchema.optional().default({}),
  humanTasks: humanTasksSchema.optional().default({}),
  cors: corsSchema.optional().default({}),
  rateLimiting: rateLimitSchema.optional().default({}),
  startup: startupSchema.optional().default({}),
  limits: LimitsConfigSchema.optional(),
  rlsEnforcement: z.object({
    mode: z.enum(['off', 'sensitive', 'all']).default('sensitive'),
    entityOverrides: z.record(z.string(), z.enum(['on', 'off'])).optional(),
    allowBootstrapEntities: z.boolean().default(false),
    bypassRoleName: z.string().optional(),
    classifyFilters: z.boolean().default(true),
    /**
     * When omitted, defaults to `true` whenever RLS enforcement is active (`mode !== 'off'` or
     * any `entityOverrides` entry is `'on'`) and `false` when enforcement is completely off.
     * Set explicitly to `false` to downgrade startup failures to warnings/healthcheck status.
     * One exception to the `false` default: when enforcement is off and the login cannot read the
     * policy catalog, MJAPI still refuses to start unless this is set to `false` explicitly.
     */
    strictStartupCheck: z.boolean().optional(),
  }).default({
    mode: 'sensitive',
    allowBootstrapEntities: false,
    classifyFilters: true,
  }),

  apiKey: z.string().optional(),
  baseUrl: z.string().default('http://localhost'),
  publicUrl: z.string().optional().default(process.env.MJAPI_PUBLIC_URL || ''), // Public URL for callbacks (e.g., ngrok URL when developing)

  dbHost: z.string().default('localhost'),
  dbDatabase: z.string(),
  dbPort: z.number({ coerce: true }).default(1433),
  dbUsername: z.string(),
  dbPassword: z.string(),
  dbReadOnlyUsername: z.string().optional(),
  dbReadOnlyPassword: z.string().optional(),
  dbTrustServerCertificate: StrictBoolean().transform((v) => (v === undefined ? undefined : v ? 'Y' : 'N')),
  dbInstanceName: z.string().optional(),
  graphqlPort: z.coerce.number().default(4000),

  ___codeGenAPIURL: z.string().optional(),
  ___codeGenAPIPort: z.coerce.number().optional().default(3999),
  ___codeGenAPISubmissionDelay: z.coerce.number().optional().default(5000),
  graphqlRootPath: z.string().optional().default('/'),
  /**
   * Path prefix MJAPI mounts every route it serves under (core routes and server extensions), on its own
   * listener. `/` unless a proxy forwards a prefix WITHOUT stripping it (e.g. CloudFront `/api/*` → MJAPI):
   * then set `MJAPI_BASE_PATH=/api`. Independent of `graphqlRootPath`, which is only Apollo's path. MJ #5674.
   */
  apiBasePath: z.string().optional().default('/'),
  enableIntrospection: StrictBoolean(false),
  websiteRunFromPackage: z.coerce.number().optional(),
  userEmailMap: z
    .string()
    .transform((val) => z.record(z.string()).parse(JSON.parse(val)))
    .optional(),
  mjCoreSchema: z.string(),
  /**
   * Server execution role for horizontal scaling:
   * - `'all'` (default): runs both interactive HTTP/GraphQL/WebSocket handlers and background worker loops.
   * - `'api'`: runs interactive HTTP/GraphQL/WebSocket handlers only; background worker loops are skipped.
   * - `'worker'`: runs background worker loops (`ScheduledJobsService`, `IntegrationSyncWorkerService`,
   *   `StartTaskGraphDispatcher`, `StartWorkQueueHost`, `SessionJanitor`, reconcilers).
   */
  serverRole: z.enum(['all', 'api', 'worker']).optional().default('all'),
  /** Per-server async HTTP compression. Zero concurrency restores fully synchronous compression. */
  responseCompression: z.object({
    asyncMinBytes: z.number().int().positive().optional(),
    maxConcurrent: z.number().int().nonnegative().optional(),
    maxPendingBytes: z.number().int().nonnegative().optional(),
  }).optional(),
});

export type { ServerRole };

export type UserHandlingInfo = z.infer<typeof userHandlingInfoSchema>;
export type { UserImpersonationConfig };
export type MagicLinkConfig = z.infer<typeof magicLinkSchema>;
export type WidgetConfig = z.infer<typeof widgetSchema>;
export type TelephonyConfig = z.infer<typeof telephonySchema>;
export type RealtimeConfig = z.infer<typeof realtimeSchema>;
export type EngagementBeaconConfig = z.infer<typeof EngagementBeaconSchema>;
export type ConversationBrowserConfig = z.infer<typeof conversationBrowserSchema>;
export type IdentityVerificationConfig = z.infer<typeof IdentityVerificationConfigSchema>;
export type TwilioTelephonyConfig = z.infer<typeof twilioTelephonySchema>;
export type VonageTelephonyConfig = z.infer<typeof vonageTelephonySchema>;
export type RingCentralTelephonyConfig = z.infer<typeof ringcentralTelephonySchema>;
export type LiveKitSipTelephonyConfig = z.infer<typeof livekitSipTelephonySchema>;
export type TeamsMeetingsConfig = z.infer<typeof teamsMeetingsSchema>;
export type DatabaseSettingsInfo = z.infer<typeof databaseSettingsInfoSchema>;
export type ViewingSystemSettingsInfo = z.infer<typeof viewingSystemInfoSchema>;
export type RESTApiOptions = z.infer<typeof restApiOptionsSchema>;
export type SqlLoggingOptions = z.infer<typeof sqlLoggingOptionsSchema>;
export type SqlLoggingInfo = z.infer<typeof sqlLoggingSchema>;
export type AuthProviderConfig = z.infer<typeof authProviderSchema>;
export type ComponentRegistryConfig = z.infer<typeof componentRegistrySchema>;
export type ScheduledJobsConfig = z.infer<typeof scheduledJobsSchema>;
export type EventLoopMonitorConfig = z.infer<typeof eventLoopMonitorSchema>;
export type IntegrationSyncWorkerConfig = z.infer<typeof integrationSyncWorkerSchema>;
export type { WorkQueueConfig } from './services/workQueueConfig.js';
export type TelemetryConfig = z.infer<typeof telemetrySchema>;
export type QueryDialectConfig = z.infer<typeof queryDialectSchema>;
export type MultiTenancyConfig = z.infer<typeof multiTenancySchema>;
export type ServerExtensionConfig = z.infer<typeof ServerExtensionSchema>;
export type CacheSettingsConfig = z.infer<typeof CacheSettingsSchema>;
export type LoggingSettingsConfig = z.infer<typeof loggingSettingsSchema>;
export type AIPromptRunsConfig = z.infer<typeof aiPromptRunsSchema>;
export type DecisionsConfig = z.infer<typeof decisionsSchema>;
export type FeedbackGithubSettingsConfig = z.infer<typeof feedbackGithubSettingsSchema>;
export type FeedbackSettingsConfig = z.infer<typeof feedbackSettingsSchema>;
export type CorsConfig = z.infer<typeof corsSchema>;
export type RateLimitConfig = z.infer<typeof rateLimitSchema>;
export type StartupConfig = z.infer<typeof startupSchema>;
export type LimitsConfigInput = z.infer<typeof LimitsConfigSchema>;
export type ConfigInfo = z.infer<typeof configInfoSchema>;

/**
 * Default MJServer configuration values.
 * These provide sensible defaults for all optional settings, with environment variable overrides.
 *
 * Priority order (highest to lowest):
 * 1. User's mj.config.cjs overrides
 * 2. Environment variables (referenced here in defaults)
 * 3. Hardcoded default values
 *
 * This means minimal configs only need to override if they want something different
 * than both the environment variable AND the default value.
 */
export const DEFAULT_SERVER_CONFIG: Partial<z.input<typeof configInfoSchema>> = {
  // Database connection settings (environment-driven with defaults)
  dbHost: process.env.DB_HOST ?? 'localhost',
  dbPort: process.env.DB_PORT ? parseInt(process.env.DB_PORT, 10) : 1433,
  dbDatabase: process.env.DB_DATABASE,
  dbUsername: process.env.DB_USERNAME,
  dbPassword: process.env.DB_PASSWORD,
  dbReadOnlyUsername: process.env.DB_READ_ONLY_USERNAME,
  dbReadOnlyPassword: process.env.DB_READ_ONLY_PASSWORD,
  dbTrustServerCertificate: process.env.DB_TRUST_SERVER_CERTIFICATE?.trim()
    ? process.env.DB_TRUST_SERVER_CERTIFICATE
    : undefined,
  dbInstanceName: process.env.DB_INSTANCE_NAME,
  mjCoreSchema: process.env.MJ_CORE_SCHEMA ?? '__mj',

  // GraphQL server settings (environment-driven with defaults)
  graphqlPort: process.env.GRAPHQL_PORT ? parseInt(process.env.GRAPHQL_PORT, 10) : 4000,
  graphqlRootPath: process.env.GRAPHQL_ROOT_PATH ?? '/',
  apiBasePath: process.env.MJAPI_BASE_PATH ?? '/',
  baseUrl: process.env.GRAPHQL_BASE_URL ?? 'http://localhost',
  publicUrl: process.env.MJAPI_PUBLIC_URL,
  enableIntrospection: process.env.ENABLE_INTROSPECTION?.trim()
    ? process.env.ENABLE_INTROSPECTION
    : undefined,
  apiKey: process.env.MJ_API_KEY,
  websiteRunFromPackage: process.env.WEBSITE_RUN_FROM_PACKAGE ? parseInt(process.env.WEBSITE_RUN_FROM_PACKAGE, 10) : undefined,
  serverRole: ResolveServerRole(process.env.MJ_SERVER_ROLE),

  // User handling defaults
  userHandling: {
    autoCreateNewUsers: true,
    newUserLimitedToAuthorizedDomains: false,
    newUserAuthorizedDomains: [],
    // 'UI' ONLY, deliberately (issue #4260). Auto-provisioning is on by default above, with no
    // domain restriction, so this list is the standing authority of anyone the configured IdP will
    // issue a token for. On the baseline seed 'Developer' and 'Integration' hold unfiltered
    // CanUpdate on ~439 of the database's ~446 entities, so defaulting every such identity into
    // either grants broad data-plane access no host should hand out by default. (The MJ: Users
    // escalation this list also used to guard against — writing your own Type to 'Owner' — is now
    // closed at the entity layer regardless of role: see MJUserEntityServer in
    // @memberjunction/core-entities-server.) 'UI' carries the end-user surface (conversations,
    // views, dashboards, settings) and no write on MJ: Users. Hosts that need more grant it
    // per-deployment.
    newUserRoles: ['UI'],
    updateCacheWhenNotFound: true,
    updateCacheWhenNotFoundDelay: 5000,
    // The seeded system user, named by `Name`. Its Email ('not.set@nowhere.com') resolves too —
    // resolution tries both columns — but naming it this way keeps the default readable as what it
    // is, rather than as an address nobody can receive mail at.
    contextUserForNewUserCreation: 'System',
    CreateUserApplicationRecords: true,
    UserApplications: [],
    inviteOnly: false,
    requireVerifiedEmail: false,
    verifiedEmailOptionalProviders: [],
  },

  // User impersonation defaults — strictly OFF everywhere unless MJ_ENABLE_USER_IMPERSONATION='true'
  // (or userImpersonation.enabled=true in mj.config.cjs) AND a role holds the User Impersonation authorization.
  userImpersonation: UserImpersonationDefaultsFromEnv(process.env),

  // Database settings (with environment variable for cache refresh)
  databaseSettings: {
    connectionTimeout: 45000,
    requestTimeout: 30000,
    metadataCacheRefreshInterval: isFinite(Number(process.env.METADATA_CACHE_REFRESH_INTERVAL))
      ? Number(process.env.METADATA_CACHE_REFRESH_INTERVAL)
      : 180000,
    concurrencyCheck: 'off',
    deltaUpdates: true,
    loadQueryMetadata: false,
    typedQueryDrift: 'warn',
    connectionPool: {
      max: 50,
      min: 5,
      idleTimeoutMillis: 30000,
      acquireTimeoutMillis: 30000,
    }
  },

  // Viewing system defaults
  viewingSystem: {
    enableSmartFilters: true,
  },

  // REST API defaults
  restApiOptions: {
    enabled: false,
  },

  // SQL logging defaults
  sqlLogging: {
    enabled: true,
    defaultOptions: {
      formatAsMigration: false,
      statementTypes: 'both',
      batchSeparator: 'GO',
      prettyPrint: true,
      logRecordChangeMetadata: false,
      retainEmptyLogFiles: false,
      verboseOutput: false,
    },
    allowedLogDirectory: './logs/sql',
    maxActiveSessions: 5,
    autoCleanupEmptyFiles: true,
    sessionTimeout: 3600000
  },

  // Scheduled jobs defaults
  scheduledJobs: {
    enabled: true,
    systemUserEmail: 'not.set@nowhere.com',
    maxConcurrentJobs: 5,
    defaultLockTimeout: 600000,
    staleLockCleanupInterval: 300000,
    routineIndexRefreshMinutes: 60,
    missingDriverGraceMinutes: 360,
    jobReconcileIntervalMs: 300000
  },

  // Event-loop stall monitor defaults (MJ #5510) — on; warns on a >=1s stall, 5s sampling window
  eventLoopMonitor: {
    enabled: true,
    warnThresholdMs: 1000,
    sampleIntervalMs: 5000
  },

  // Background sweeps that query the database on a timer (session janitor, bridge and conversation-
  // detail reconcilers, agent-run watchdog). Defaults are the values MJAPI always used; each has an
  // env override (MJ_SESSION_JANITOR_*, MJ_BRIDGE_RECONCILER_*, MJ_CONVERSATION_DETAIL_RECONCILER_*,
  // MJ_AGENT_RUN_WATCHDOG_SWEEP_INTERVAL_MS), read here rather than in the schema because this object
  // is the merge base (see the telemetry note below). A bad value fails startup, naming the variable.
  // guides/SERVERLESS_DATABASE_AUTO_PAUSE_GUIDE.md lists every switch.
  agentSessions: AgentSessionsDefaultsFromEnv(process.env),
  conversationDetailReconciler: ConversationDetailReconcilerDefaultsFromEnv(process.env),
  agentRunWatchdog: AgentRunWatchdogDefaultsFromEnv(process.env),
  // Task-graph dispatcher tuning (env MJ_TASK_GRAPH_IDLE_MAX_BACKOFF_SECONDS); empty keeps the dispatcher's defaults.
  taskGraphDispatcher: TaskGraphDispatcherDefaultsFromEnv(process.env),

  // Integration sync worker defaults (off — syncs run inline unless a worker is enabled)
  integrationSyncWorker: {
    enabled: false,
    systemUserEmail: 'not.set@nowhere.com',
    pollingIntervalMs: 15000,
    maxConcurrentRuns: 3
  },

  // Work queue host defaults (off until an instance opts in)
  workQueue: DEFAULT_WORK_QUEUE_CONFIG,

  // Realtime WebRTC SDP broker defaults (on by default; can be disabled via MJ_REALTIME_ENABLED=false)
  realtime: {
    enabled: RealtimeEnabledDefault(process.env.MJ_REALTIME_ENABLED),
  },

  // Telemetry defaults — on unless the operator turns it off via MJ_TELEMETRY_ENABLED.
  //
  // The env read lives HERE rather than in telemetrySchema for the same reason as
  // loggingSettings.graphql.logVariables below: this object is the merge BASE, so any key it
  // supplies is always present by the time Zod parses, and a schema-level `.default()` can never
  // fire. An unset (or empty) variable leaves telemetry enabled; anything parseBooleanEnv reads as
  // false ('false', '0', 'no', 'off') disables it.
  telemetry: {
    enabled: TelemetryEnabledDefault(process.env.MJ_TELEMETRY_ENABLED),
    level: 'standard'
  },

  // Cache settings defaults
  cacheSettings: {
    // One large response's worth of storage, matching the compression cache's per-body allowance.
    columnarMemoMB: 8,
    // All four bodies (2 shapes x 2 formats) measured 180.82 MiB at the UTF-16 bound on a core MJ
    // database of 553 entities; 256 leaves room for deployments with more entities. See
    // MetadataDatasetMemo.DefaultBudgetMiB.
    metadataDatasetMemoMB: 256,
    maxMemoryMB: 150,
    maxPercentOfCachePerEntity: 50,
    maxEntryPercentOfCache: 'auto',
    defaultTTLSeconds: 0,
    evictionSweepIntervalSeconds: 300,
    verboseLogging: false,
    engineSweepIntervalSeconds: 300,
  },

  // Logging settings defaults — variables logging is always off unless the operator
  // sets MJ_LOG_GRAPHQL_VARIABLES=true (or sets logVariables in mj.config.cjs).
  // NOTE: this only governs the opt-in verbose-echo middleware. The always-on request
  // log in context.ts already strips variables unconditionally.
  loggingSettings: {
    graphql: {
      logVariables: parseBooleanEnv(process.env.MJ_LOG_GRAPHQL_VARIABLES),
    },
  },

  // Auth providers.
  //
  // Empty by design. This used to be a hard-coded block that enumerated Entra / Auth0 / Cognito
  // inline and built each config from its environment variables. That made env-var configuration
  // a closed domain: a third-party provider could register a driver class and take a metadata row
  // or an explicit entry here, but it could never offer the "set two variables and you're done"
  // experience, because the enumeration lived in core.
  //
  // Each provider class now owns its own mapping via the optional static
  // `ConfigFromEnvironment` (see IEnvironmentConfigurableProvider in @memberjunction/auth-providers),
  // and `initializeAuthProviders()` collects them through the ClassFactory registry.
  //
  // Discovery cannot happen here: this literal is evaluated when config.ts is imported, which is
  // BEFORE @memberjunction/auth-providers loads and the driver classes register. It is deferred to
  // registration time, where the registry is populated.
  authProviders: [],
};

/**
 * Absolute path to the resolved config file, captured during {@link loadConfig}.
 * `undefined` when no config file was found (defaults in use). Rendered in the
 * startup summary `Config` line. Declared before `configInfo` so the assignment
 * inside `loadConfig()` (invoked below) is not in its temporal dead zone.
 */
export let ConfigFilePath: string | undefined;

export {
  /** @deprecated Use {@link ConfigFilePath} instead. */
  ConfigFilePath as configFilePath,
};

export const configInfo: ConfigInfo = LoadConfig();  // case-violation-ok-legacy-back-compat: the PascalCase name is already taken in this scope

export const {
  dbUsername,
  dbPassword,
  dbHost,
  dbDatabase,
  dbPort,
  dbTrustServerCertificate,
  dbInstanceName,
  graphqlPort,
  ___codeGenAPIURL,
  ___codeGenAPIPort,
  ___codeGenAPISubmissionDelay,
  graphqlRootPath,
  enableIntrospection,
  websiteRunFromPackage,
  userEmailMap,
  apiKey,
  baseUrl,
  publicUrl,
  mjCoreSchema: mj_core_schema,
  dbReadOnlyUsername,
  dbReadOnlyPassword,
  restApiOptions: RESTApiOptions,
} = configInfo;

export function LoadConfig() {
  const configSearchResult = explorer.search(process.cwd());

  // Start with DEFAULT_SERVER_CONFIG as base
  let mergedConfig = DEFAULT_SERVER_CONFIG;

  // If user config exists, merge it with defaults
  if (configSearchResult && !configSearchResult.isEmpty) {
    // Resolved config-file path. Surfaced in the startup summary `Config` line at standard
    // level (see StartupLogger). Demoted to verbose-only here to avoid a duplicate inline line.
    ConfigFilePath = configSearchResult.filepath;
    LogStatusEx({ message: `Config file found at ${configSearchResult.filepath}`, verboseOnly: true });

    // Merge user config with defaults (user config takes precedence)
    mergedConfig = mergeConfigs(DEFAULT_SERVER_CONFIG, configSearchResult.config);
  } else {
    LogStatus(`No config file found, using DEFAULT_SERVER_CONFIG`);
  }

  // Validate the merged configuration
  const configParsing = configInfoSchema.safeParse(mergedConfig);
  if (!configParsing.success) {
    LogError('Error parsing config file', null, JSON.stringify(configParsing.error.issues, null, 2));
    throw new Error('Configuration validation failed');
  }

  const rawDevAuthEnv = process.env.MJ_DEV_AUTH_ENABLED?.trim().toLowerCase();
  const isDevAuthEnabled =
    rawDevAuthEnv === 'true' || rawDevAuthEnv === '1' || configParsing.data.devAuth?.enabled === true;
  if (isDevAuthEnabled && process.env.NODE_ENV?.trim().toLowerCase() === 'production') {
    throw new Error(
      '[SECURITY] Local dev auth (MJ_DEV_AUTH_ENABLED) is strictly forbidden when NODE_ENV=production. Refusing to start.'
    );
  }

  // Enforce invite-only security invariants at config load so inherited defaults
  // (autoCreateNewUsers: true, newUserRoles: ['UI']) can never silently bypass invite-only mode.
  configParsing.data.userHandling = NormalizeInviteOnlyUserHandling(configParsing.data.userHandling);

  // Refuse any userEmailMap entry that maps an external identity to a built-in System or Anonymous principal.
  const scheduledSystemEmail = configParsing.data.scheduledJobs?.systemUserEmail;
  if (configParsing.data.userEmailMap) {
    for (const [sourceEmail, targetEmail] of Object.entries(configParsing.data.userEmailMap)) {
      if (
        IsSystemUserIdentity(targetEmail, scheduledSystemEmail ? [scheduledSystemEmail] : []) ||
        IsAnonymousUserIdentity(targetEmail)
      ) {
        throw new Error(
          `[SECURITY] userEmailMap entry '${sourceEmail}' -> '${targetEmail}' cannot target a built-in System or Anonymous principal.`
        );
      }
    }
  }

  // Resolve unset dbTrustServerCertificate to 'Y' on SQL Server in 6.3 for compatibility, with a startup warning.
  if (configParsing.data.dbTrustServerCertificate === undefined) {
    const platform = (process.env.DB_PLATFORM ?? 'sqlserver').trim().toLowerCase();
    if (platform === 'sqlserver') {
      configParsing.data.dbTrustServerCertificate = 'Y';
      console.warn(
        '[SECURITY] DB_TRUST_SERVER_CERTIFICATE / dbTrustServerCertificate is unset; defaulting to true (\'Y\') on SQL Server in 6.3 for backwards compatibility. Set DB_TRUST_SERVER_CERTIFICATE=false for verified TLS; the unset default will flip to false in MJ v7.'
      );
    } else {
      configParsing.data.dbTrustServerCertificate = 'N';
    }
  }

  if (!configParsing.data.userHandling?.requireVerifiedEmail && !configParsing.data.userHandling?.inviteOnly) {
    console.warn(
      '[SECURITY] userHandling.requireVerifiedEmail is false; external tokens omitting email_verified/xms_edov are currently accepted. Set userHandling.requireVerifiedEmail: true (new installs default to true; MJ v7 will default to true). See guides/AUTH_PROVIDER_VERIFIED_EMAIL_SETUP.md.'
    );
  }

  // Register optional Tier 2 (`MjConfig`) execution limits with the process-wide resolver.
  // When `limits` is omitted in mj.config.cjs, passing `null` clears any prior override so
  // LimitsConfigResolver falls back to DEFAULT_MJ_LIMITS_CONFIG.
  LimitsConfigResolver.Instance.RegisterMjConfigLimits(configParsing.data.limits ?? null);

  // Register user impersonation configuration into the process-wide GlobalObjectStore slot so
  // resolvers and auth guards can inspect it without pulling full DB config validation into unit tests.
  RegisterServerUserImpersonationConfig(configParsing.data.userImpersonation);
  RegisterBulkEditPreviewTokenKeyMaterial({
    ConfiguredSecret: configParsing.data.bulkEdit?.previewTokenSecret,
    FallbackKeyMaterial: configParsing.data.magicLink?.rsaPrivateKey || configParsing.data.apiKey || process.env.MJ_ENCRYPTION_KEY,
  });

  return configParsing.data;
}

/** @deprecated Use {@link LoadConfig}. */
export function loadConfig() {
  return LoadConfig();
}
