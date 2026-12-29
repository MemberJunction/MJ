import pg from 'pg';
import { MJPostgresTypes } from './pgTypeParsers.js';
import { PgSslVerifiesServer } from './pgSsl.js';

/**
 * Configuration for establishing a PostgreSQL connection pool.
 */
export interface PGConnectionConfig {
    /** PostgreSQL host */
    Host: string;
    /** PostgreSQL port (default: 5432) */
    Port?: number;
    /** Database name */
    Database: string;
    /** Username */
    User: string;
    /** Password. Ignored when {@link PasswordSource} is set. */
    Password: string;
    /**
     * Supplies the password for each new physical connection, for token-based logins (Microsoft
     * Entra ID, AWS RDS IAM) whose tokens expire. node-postgres calls it every time the pool opens
     * a connection, so a rotated token is picked up without restarting. See `BuildPgPasswordSource`.
     * A pool with a source refuses `SSL` that does not verify the server.
     */
    PasswordSource?: () => Promise<string>;
    /**
     * TLS for the connection, as node-postgres takes it. Build it with `BuildPgSslConfig` so every
     * client follows the same `PG_SSL_*` settings. When unset, TLS is on (without server
     * verification rules beyond node's defaults) only when `NODE_ENV` is `production`.
     */
    SSL?: boolean | pg.ConnectionConfig['ssl'];
    /** Maximum number of connections in the pool (default: 20) */
    MaxConnections?: number;
    /** Minimum number of connections in the pool (default: 2) */
    MinConnections?: number;
    /** Idle timeout in milliseconds (default: 30000) */
    IdleTimeoutMillis?: number;
    /** Connection timeout in milliseconds (default: 30000) */
    ConnectionTimeoutMillis?: number;
    /**
     * Server-side limit on how long one statement may run, in milliseconds. Sent in the startup
     * packet as `statement_timeout`, so it applies to every backend from its first statement, and
     * PostgreSQL cancels the statement itself when it is exceeded. Omitted or 0 means no limit.
     */
    StatementTimeoutMs?: number;
    /**
     * Server-side limit on how long a session may sit idle inside an open transaction, in
     * milliseconds, sent as `idle_in_transaction_session_timeout`. PostgreSQL ends a session that
     * exceeds it, which releases the transaction's locks. Omitted or 0 means no limit.
     */
    IdleInTransactionSessionTimeoutMs?: number;
    /** MemberJunction schema name (default: __mj) */
    MJCoreSchemaName?: string;
    /**
     * libpq-style connection options applied at startup, passed verbatim as
     * pg.PoolConfig.options. Common use: server-side GUCs that should take
     * effect from the first query, e.g. `-c statement_timeout=30000`. Unlike
     * a runtime `SET` on the pool's `connect` event, this is included in the
     * PostgreSQL startup packet and is honored by every backend including the
     * one created during the Initialize() verify-SELECT-1 step.
     */
    Options?: string;
}

/**
 * Builds the libpq `options` startup string for pooled PostgreSQL backends.
 *
 * Defaults `-c jit=off` unless the caller already specified a `jit` GUC: PostgreSQL's LLVM
 * JIT compiler triggers on multi-view RLS queries (such as `GetAgentRunTree`, which expands to
 * >3,000 plan nodes across `security_barrier` views) and can spend 30–60s compiling IR for a
 * query that executes in <20ms without JIT.
 */
export function BuildPGStartupOptions(explicitOptions?: string): string {
    const trimmed = explicitOptions?.trim() ?? '';
    if (/(?:^|\s)(?:-c\s*|--)?jit\s*=/i.test(trimmed)) {
        return trimmed;
    }
    return trimmed.length > 0 ? `${trimmed} -c jit=off` : '-c jit=off';
}

/**
 * Manages the PostgreSQL connection pool lifecycle.
 * Provides a clean API for acquiring and releasing connections.
 */
export class PGConnectionManager {
    private _pool: pg.Pool | null = null;
    private _config: PGConnectionConfig | null = null;

    /**
     * Returns the active connection pool. Throws if not initialized.
     */
    get Pool(): pg.Pool {
        if (!this._pool) {
            throw new Error('PostgreSQL connection pool is not initialized. Call Initialize() first.');
        }
        return this._pool;
    }

    /**
     * Whether the pool is currently initialized and connected.
     */
    get IsConnected(): boolean {
        return this._pool != null;
    }

    /**
     * Returns the current configuration.
     */
    get Config(): PGConnectionConfig | null {
        return this._config;
    }

    /**
     * Whether this manager owns its pool (created it) vs sharing an external one.
     * Shared pools are NOT closed when Close() is called.
     */
    private _ownsPool: boolean = true;
    private _lifecycleGeneration: number = 0;
    /** The newest Initialize() call, or null when Close() or InitializeWithExistingPool() came after it. */
    private _latestInitialize: Promise<void> | null = null;

    /**
     * Initializes the connection pool with the given configuration. A call that a newer Initialize()
     * replaces settles with the result of the newer call.
     */
    async Initialize(config: PGConnectionConfig): Promise<void> {
        const ssl = config.SSL ?? (process.env.NODE_ENV === 'production');
        assertPasswordSourceTransport(config, ssl);

        const run = this.openPool(config, ssl, ++this._lifecycleGeneration);
        this._latestInitialize = run;
        await run;
    }

    /** Opens, verifies and publishes a pool for `generation`, or follows the newer call that replaced it. */
    private async openPool(config: PGConnectionConfig, ssl: boolean | pg.ConnectionConfig['ssl'], generation: number): Promise<void> {
        if (this._pool && this._ownsPool) {
            await this.closeCurrentPool();
            if (this._lifecycleGeneration !== generation) {
                await this._latestInitialize;
                return;
            }
        }

        const pool = this.createPool(config, ssl);
        try {
            await this.verifyPool(pool);
        } catch (err) {
            await pool.end().catch(() => undefined);
            if (this._lifecycleGeneration !== generation) {
                await this._latestInitialize;
                return;
            }
            throw err;
        }

        if (this._lifecycleGeneration !== generation) {
            await pool.end().catch(() => undefined);
            await this._latestInitialize;
            return;
        }

        this._pool = pool;
        this._config = config;
        this._ownsPool = true;
    }

    private createPool(config: PGConnectionConfig, ssl: boolean | pg.ConnectionConfig['ssl']): pg.Pool {
        const pool = new pg.Pool({
            host: config.Host,
            port: config.Port ?? 5432,
            database: config.Database,
            user: config.User,
            password: config.PasswordSource ?? config.Password,
            // SSL default: explicit config wins; otherwise ON in production so managed Postgres (e.g. AWS
            // Aurora with rds.force_ssl=1, the AWS default) is not rejected or silently downgraded to an
            // unencrypted channel. Dev/local stays OFF unless explicitly enabled. For Aurora, pass an SSL
            // object (e.g. { rejectUnauthorized: true, ca: <Aurora CA bundle> }) via config.SSL.
            ssl,
            max: config.MaxConnections ?? 20,
            min: config.MinConnections ?? 2,
            idleTimeoutMillis: config.IdleTimeoutMillis ?? 30000,
            connectionTimeoutMillis: config.ConnectionTimeoutMillis ?? 30000,
            // Parse NUMERIC/DECIMAL and BIGINT to JS numbers (pg's default is strings) and
            // DATE to UTC midnight (pg's default is server-local midnight) — see
            // MJPostgresTypes. Pools passed to InitializeWithExistingPool must set this
            // themselves; type parsers can't be retrofitted onto an existing pool.
            types: MJPostgresTypes,
            // TCP keepalive (SO_KEEPALIVE) on every pooled socket. A long CodeGen run leaves
            // pooled connections idle for minutes at a time; without keepalive probes, a NAT
            // gateway / load balancer / security-group idle timer anywhere on the path (e.g. a
            // GitHub-Actions runner talking to a public Aurora endpoint) silently drops the
            // flow and the next use of that socket surfaces as `read ECONNRESET`. Probing from
            // 10s keeps the mapping alive well inside every common idle window.
            keepAlive: true,
            keepAliveInitialDelayMillis: 10000,
            // libpq startup options — defaults `-c jit=off` (and preserves any caller options
            // such as `-c statement_timeout=30000`), applied by every backend from connection #1.
            options: BuildPGStartupOptions(config.Options),
            ...PGConnectionManager.serverTimeouts(config),
        });

        // An idle connection the server drops is emitted on the pool; without a listener Node exits.
        pool.on('error', (err) => {
            console.error('[PGConnectionManager] Idle connection error (connection evicted):', err.message);
        });

        return pool;
    }

    private async verifyPool(pool: pg.Pool): Promise<void> {
        const client = await pool.connect();
        try {
            await client.query('SELECT 1');
        } finally {
            client.release();
        }
    }

    /** The server-side timeouts to put in the pool config, leaving out any that are unset or 0. */
    private static serverTimeouts(config: PGConnectionConfig): Pick<pg.PoolConfig, 'statement_timeout' | 'idle_in_transaction_session_timeout'> {
        const timeouts: Pick<pg.PoolConfig, 'statement_timeout' | 'idle_in_transaction_session_timeout'> = {};
        if (config.StatementTimeoutMs && config.StatementTimeoutMs > 0) {
            timeouts.statement_timeout = config.StatementTimeoutMs;
        }
        if (config.IdleInTransactionSessionTimeoutMs && config.IdleInTransactionSessionTimeoutMs > 0) {
            timeouts.idle_in_transaction_session_timeout = config.IdleInTransactionSessionTimeoutMs;
        }
        return timeouts;
    }

    /**
     * Sets an existing pool for this manager to use without creating a new one.
     * The manager will NOT close a shared pool when Close() is called.
     * This is used for per-request providers that share the primary pool.
     */
    InitializeWithExistingPool(pool: pg.Pool, config: PGConnectionConfig): void {
        this._lifecycleGeneration++;
        this._latestInitialize = null;
        this._pool = pool;
        this._config = config;
        this._ownsPool = false;
    }

    /**
     * Acquires a client from the pool for manual connection management.
     */
    async AcquireClient(): Promise<pg.PoolClient> {
        return this.Pool.connect();
    }

    /**
     * Executes a query using the pool directly (auto-acquires and releases).
     */
    async Query<T extends pg.QueryResultRow = Record<string, unknown>>(
        text: string,
        values?: unknown[]
    ): Promise<pg.QueryResult<T>> {
        return this.Pool.query<T>(text, values);
    }

    /**
     * Closes the connection pool and releases all connections.
     * If the pool was shared via InitializeWithExistingPool(), this is a no-op
     * since the pool lifecycle is managed by the original owner.
     *
     * Race-safe: clears `_pool` *before* awaiting `pool.end()` so concurrent
     * callers (e.g. parallel `Refresh()` → `Config()` → `Initialize()` paths
     * during `mj sync push --isolated-transactions`) can't both observe a
     * non-null `_pool` and both invoke `pool.end()` on the same pool, which
     * `pg-pool` rejects with `Called end on pool more than once`. The local
     * `pool` reference keeps the awaited end() bound to the correct instance.
     */
    async Close(): Promise<void> {
        this._lifecycleGeneration++;
        this._latestInitialize = null;
        await this.closeCurrentPool();
    }

    private async closeCurrentPool(): Promise<void> {
        const pool = this._pool;
        const ownsPool = this._ownsPool;
        this._pool = null;
        this._config = null;
        if (pool && ownsPool) {
            await pool.end();
        }
    }
}

/**
 * A pool given a {@link PGConnectionConfig.PasswordSource} carries a token login (only token modes
 * use a source), so it must verify the server: the backstop behind `BuildPgPasswordSource` for a
 * source built any other way.
 */
function assertPasswordSourceTransport(config: PGConnectionConfig, ssl: boolean | pg.ConnectionConfig['ssl']): void {
    if (!config.PasswordSource || (typeof ssl === 'object' && PgSslVerifiesServer(ssl))) {
        return;
    }
    throw new Error(
        'PGConnectionManager: a PasswordSource (token login) was given, but PostgreSQL TLS does not verify the server. ' +
        'Refusing to send the token. Build SSL with BuildPgSslConfig and set PG_SSL_MODE to verify-ca or verify-full.'
    );
}
