/**
 * bootstrap.ts — the SERVER (in-process) integration bootstrap.
 *
 * This module owns the SERVER transport: it connects directly to the database
 * (SQL Server / PostgreSQL) and imports `@memberjunction/server-bootstrap-lite` to
 * register the server generated entity subclasses. It is therefore server-laden by
 * design — a CLIENT dispatcher must NOT import it (import `bootstrapIntegrationClient`
 * from `./bootstrap-client` / the package's `./client` subpath instead, which loads
 * only client packages).
 *
 * The load-bearing invariant (D1): the InstrumentedLocalStorageProvider MUST be
 * installed as the FIRST caller of `LocalCacheManager.Instance.Initialize(...)` —
 * before any provider setup (`setupSQLServerClient`) — or instrumentation is a silent
 * no-op (`Initialize` is first-caller-wins). The process-global handoff state and the
 * shared client-safe helpers (preflightMJAPI, assertOwnsProcess, installInstrumented-
 * CacheFirst, the getActive* accessors, the interfaces) live in `./bootstrap-shared`
 * so both this module and the client bootstrap publish/read the same install.
 */
import sql from 'mssql';
import { LocalCacheManager, InMemoryLocalStorageProvider, Metadata, SetProvider, StartupManager } from '@memberjunction/core';
import type { UserInfo, IMetadataProvider } from '@memberjunction/core';
import { setupSQLServerClient, SQLServerProviderConfigData } from '@memberjunction/sqlserver-dataprovider';
import { DiscoverMJConfig, LoadDynamicPackages } from '@memberjunction/dynamic-packages';
import { UserCache, GetServerPrincipal, GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { ArmRLSStampingCensus, IsRLSStampingCensusEnabled } from './rls-census';
import { InstrumentedLocalStorageProvider } from './instrumented-cache';
import { LoadEnv, LoadDbConfig, LoadTestRequestTimeout } from './config';
import type { DbConfig } from './config';
import {
    AssertOwnsProcess,
    AssertIntegrationStartupSucceeded,
    GetActiveIntegrationBootstrap,
    SetActiveStorage,
    SetCurrentServerBootstrap,
    type IntegrationBootstrapContext,
    type BootstrapServerOptions
} from './bootstrap-shared';
// Side-effect import: registers the SERVER generated entity subclasses on the ClassFactory
// so entity_object results materialize as real (server) BaseEntity instances.
import '@memberjunction/server-bootstrap-lite';

// Re-export the shared surface so existing barrel consumers keep working unchanged.
export * from './bootstrap-shared';

/** Resolve the context user: MJ_TEST_USER_EMAIL override → Owner-type → first user. */
function resolveContextUser(email?: string): UserInfo {
    const wanted = email?.toLowerCase();
    const users = UserCache.Instance.Users;
    const user =
        (wanted ? users.find(u => u.Email?.toLowerCase() === wanted) : undefined)
        ?? users.find(u => u?.Type?.trim().toLowerCase() === 'owner')
        ?? users[0];
    if (!user) {
        throw new Error('No context user found in UserCache. Set MJ_TEST_USER_EMAIL or ensure the Users table is populated.');
    }
    return user;
}

/**
 * Own the process: install the instrumented cache as FIRST caller, then set up the
 * data provider for the configured backend (SQL Server by default, PostgreSQL when
 * DB_PLATFORM=postgresql) and resolve the context user. Idempotent within a process.
 * THROWS if the cache is already initialized by a different component (see assertOwnsProcess).
 *
 * The instrumented-cache-first ordering is identical on both backends — the cache
 * singleton is platform-agnostic. Only the provider setup differs, behind db.Platform.
 */
/** Process ID the integration bootstrap identifies itself with to the dynamic-package loader. */
export const INTEGRATION_TESTS_PROCESS_ID = 'integration-tests';

export async function BootstrapIntegrationServer(opts: BootstrapServerOptions = {}): Promise<IntegrationBootstrapContext> {
    const existing = GetActiveIntegrationBootstrap();
    if (existing) {
        return existing;
    }
    LoadEnv();
    // Fail fast on mis-host BEFORE reading config — never wedge instrumentation into a live cache.
    AssertOwnsProcess();
    const db = await LoadDbConfig();

    // Installed Open App server packages (mj.config.cjs dynamicPackages.server[]) register their
    // entity subclasses here, AFTER the lite manifest imported above and BEFORE the provider —
    // the same ordering MJAPI uses — so checks exercise the apps' real classes, not BaseEntity.
    const raw = DiscoverMJConfig(undefined, { searchStrategy: 'none' }); // same cwd-only search as LoadDbConfig()
    await LoadDynamicPackages({ processId: INTEGRATION_TESTS_PROCESS_ID, tier: 'server', config: raw.config, configFilePath: raw.configFilePath });

    // FIRST-CALLER cache init — MUST precede any provider setup (load-bearing on both backends).
    const storage = new InstrumentedLocalStorageProvider(opts.SharedStorage ?? new InMemoryLocalStorageProvider());
    await LocalCacheManager.Instance.Initialize(storage, {
        verboseLogging: opts.VerboseCacheLogging ?? false,
        maxSizeBytes: 512 * 1024 * 1024
    });
    SetActiveStorage(storage);

    const ctx = db.Platform === 'postgresql'
        ? await setupPostgreSQLProvider(db, storage, opts)
        : await setupSqlServerProvider(db, storage, opts);
    SetCurrentServerBootstrap(ctx);
    return ctx;
}

/** @deprecated Use {@link BootstrapIntegrationServer}. */
export async function bootstrapIntegrationServer(opts: BootstrapServerOptions = {}): Promise<IntegrationBootstrapContext> {
    return BootstrapIntegrationServer(opts);
}

/** SQL Server provider setup — the locally-proven path (unchanged behavior). */
async function setupSqlServerProvider(
    db: DbConfig, storage: InstrumentedLocalStorageProvider, opts: BootstrapServerOptions
): Promise<IntegrationBootstrapContext> {
    // Dedicated mssql pool (encrypt:false, trustServerCertificate:true — harness parity).
    const pool = await new sql.ConnectionPool({
        server: db.Host,
        port: db.Port,
        user: db.User,
        password: db.Password,
        database: db.Database,
        requestTimeout: LoadTestRequestTimeout(),
        options: { encrypt: false, trustServerCertificate: true }
    }).connect();

    const config = new SQLServerProviderConfigData(pool, db.Schema);
    if (opts.SharedStorage) {
        config.LocalStorageProvider = storage; // shared store from the first read
    }
    const provider = await setupSQLServerClient(config, { awaitDeferred: true });
    // Also flush in case Startup() had already completed earlier in this process without awaitDeferred.
    const flushed = await StartupManager.Instance.FlushDeferredEngines();
    AssertIntegrationStartupSucceeded('SQL Server', StartupManager.Instance.LastResult, flushed);
    const censusScope = IsRLSStampingCensusEnabled() && provider instanceof GenericDatabaseProvider
        ? ArmRLSStampingCensus(provider)
        : null;
    await UserCache.Instance.Refresh(provider);
    if (censusScope) {
        const bootUnstamped = censusScope.DrainUniqueLabels();
        if (bootUnstamped.length > 0) {
            throw new Error(`RLS Stamping Census FAILED during SQL Server bootstrap: [${bootUnstamped.join(', ')}]`);
        }
    }

    const user = resolveContextUser(opts.ContextUserEmail);
    return {
        Pool: pool, User: user, Storage: storage, Provider: Metadata.Provider, Db: db, // global-provider-ok: this dedicated-process bootstrap just installed the one global provider (setupSQLServerClient) — it IS the single provider for this run (D1)
        ClosePool: async () => { await pool.close(); }
    };
}

/**
 * PostgreSQL provider setup — runs the SAME downstream check code against a PG backend
 * (the PG parity lane, D5.5). PG is an OPTIONAL backend: the provider (and its `pg`
 * dependency) is dynamically imported so it stays out of the default dependency graph
 * for SQL-Server-only consumers (CLAUDE.md rule #8 category 2; declared in optionalDependencies).
 *
 * `UserCache.Refresh` is dialect-neutral, so the PG path warms the same cache the SQL
 * Server path does and resolves its context user through the same helper.
 */
async function setupPostgreSQLProvider(
    db: DbConfig, storage: InstrumentedLocalStorageProvider, opts: BootstrapServerOptions
): Promise<IntegrationBootstrapContext> {
    const { PostgreSQLDataProvider, PostgreSQLProviderConfigData } = await import('@memberjunction/postgresql-dataprovider');
    const provider = new PostgreSQLDataProvider();
    const pgConfig = new PostgreSQLProviderConfigData(
        { Host: db.Host, Port: db.Port, Database: db.Database, User: db.User, Password: db.Password },
        db.Schema,
        1 // checkRefreshIntervalSeconds > 0 → load metadata on Config
    );
    if (opts.SharedStorage) {
        pgConfig.LocalStorageProvider = storage; // shared store from the first read
    }
    await provider.Config(pgConfig);
    const censusScope = IsRLSStampingCensusEnabled() && provider instanceof GenericDatabaseProvider
        ? ArmRLSStampingCensus(provider)
        : null;
    SetProvider(provider as unknown as IMetadataProvider);
    await UserCache.Instance.Refresh(provider);
    // setupSQLServerClient runs the startup engines itself; the PostgreSQL provider does not, so
    // run them here as MJAPI does. Without this, engine-backed checks ran against unloaded engines.
    const systemUser = GetServerPrincipal() ?? undefined;
    const startupResult = await StartupManager.Instance.Startup(false, systemUser, provider as unknown as IMetadataProvider, { awaitDeferred: true });
    // Also flush in case Startup() had already completed earlier in this process without awaitDeferred.
    const flushed = await StartupManager.Instance.FlushDeferredEngines();
    AssertIntegrationStartupSucceeded('PostgreSQL', startupResult, flushed);
    if (censusScope) {
        const bootUnstamped = censusScope.DrainUniqueLabels();
        if (bootUnstamped.length > 0) {
            throw new Error(`RLS Stamping Census FAILED during PostgreSQL bootstrap: [${bootUnstamped.join(', ')}]`);
        }
    }

    const user = resolveContextUser(opts.ContextUserEmail);
    return {
        Pool: undefined, User: user, Storage: storage, Provider: Metadata.Provider, Db: db, // global-provider-ok: this dedicated-process bootstrap just installed the one global provider (SetProvider above) — it IS the single provider for this run (D1)
        ClosePool: async () => {
            const pgPool = (provider as unknown as { DatabaseConnection?: { end?: () => Promise<void> } }).DatabaseConnection;
            await pgPool?.end?.();
        }
    };
}
