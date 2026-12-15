import { DatabaseProviderBase, LogError } from '@memberjunction/core';

/** Default advisory lock resource name shared across SQL Server and PostgreSQL. */
export const METADATA_OVERRIDE_APPLY_LOCK_RESOURCE = 'MJ_MetadataOverrideApply';

/** Default lock acquisition timeout (ms). */
export const METADATA_OVERRIDE_APPLY_LOCK_TIMEOUT_MS = 30000;

/**
 * Minimal shape of a `pg.PoolClient` needed for session-scoped PostgreSQL advisory locking.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface PinnedPgClient {
    query(text: string, values?: unknown[]): Promise<{ rows?: Array<Record<string, unknown>> }>;
    release(err?: boolean | Error): void;
}

/**
 * Minimal shape of a `pg.Pool` exposing `connect()`.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface PgPoolLike {
    connect(): Promise<PinnedPgClient>;
}

/**
 * Minimal shape of an `mssql` Request used for `sp_getapplock` / `sp_releaseapplock`.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface SqlServerRequestLike {
    input(name: string, value: string | number): SqlServerRequestLike;
    query<TRow = Record<string, unknown>>(sqlText: string): Promise<{ recordset?: TRow[] }>;
}

/**
 * Minimal shape of an `mssql.ConnectionPool` instance supporting dedicated 1-connection pinning.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface SqlServerPoolLike {
    readonly config: Record<string, unknown> & {
        server?: string;
        pool?: Record<string, unknown>;
    };
    connect(): Promise<SqlServerPoolLike>;
    request(): SqlServerRequestLike;
    close(): Promise<void>;
    on?(event: 'error', listener: (err: Error) => void): unknown;
}

type SqlServerPoolConstructor = new (config: Record<string, unknown>) => SqlServerPoolLike;

/**
 * Optional lock strategy hook (primarily for deterministic concurrency tests).
 */
export interface MetadataOverrideAdvisoryLockAdapter {
    Acquire(resource: string, timeoutMs: number): Promise<() => Promise<void>>;
}

interface ProviderWithConnection {
    DatabaseConnection?: unknown;
}

const inProcessQueues = new Map<string, Promise<void>>();

/**
 * In-process async mutex used as a fallback when a provider does not expose a live SQL Server or
 * PostgreSQL pool (e.g., mock providers in unit tests).
 */
async function acquireInProcessMutex(resource: string): Promise<() => Promise<void>> {
    const previous = inProcessQueues.get(resource) ?? Promise.resolve();
    let releaseFn: () => void = () => {};
    const current = new Promise<void>((resolve) => {
        releaseFn = resolve;
    });
    const chained = previous.then(() => current);
    inProcessQueues.set(resource, chained);
    await previous;

    let released = false;
    return async () => {
        if (released) return;
        released = true;
        releaseFn();
        if (inProcessQueues.get(resource) === chained) {
            inProcessQueues.delete(resource);
        }
    };
}

function isPgPoolLike(conn: unknown): conn is PgPoolLike {
    return typeof conn === 'object' && conn !== null && typeof (conn as PgPoolLike).connect === 'function';
}

function isSqlServerPoolLike(conn: unknown): conn is SqlServerPoolLike {
    if (typeof conn !== 'object' || conn === null) {
        return false;
    }
    const candidate = conn as Partial<SqlServerPoolLike>;
    return (
        typeof candidate.config === 'object' &&
        candidate.config !== null &&
        typeof candidate.config.server === 'string' &&
        candidate.config.server.length > 0 &&
        typeof candidate.request === 'function' &&
        typeof candidate.connect === 'function' &&
        typeof candidate.close === 'function'
    );
}

/**
 * Acquires a session-scoped PostgreSQL advisory lock on a dedicated pinned `PoolClient`.
 * Uses `pg_try_advisory_lock` polling up to `timeoutMs` so a blocked caller times out cleanly
 * without modifying session `lock_timeout`, and ALWAYS unlocks and releases the client in `finally`.
 */
async function acquirePostgresSessionAdvisoryLock(
    pool: PgPoolLike,
    resource: string,
    timeoutMs: number,
): Promise<() => Promise<void>> {
    const client = await pool.connect();
    let acquired = false;
    try {
        const deadline = Date.now() + Math.max(100, timeoutMs);
        while (!acquired) {
            const res = await client.query(
                'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked',
                [resource],
            );
            const lockedVal = res.rows?.[0]?.locked;
            if (lockedVal === true || lockedVal === 't' || lockedVal === 1) {
                acquired = true;
                break;
            }
            if (Date.now() >= deadline) {
                throw new Error(
                    `Timed out after ${timeoutMs}ms waiting for PostgreSQL advisory lock '${resource}'.`,
                );
            }
            await new Promise((resolve) => setTimeout(resolve, 50));
        }

        let released = false;
        return async () => {
            if (released) return;
            released = true;
            let destroyClient = false;
            try {
                await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [resource]);
            } catch (unlockErr) {
                // Destroy the client rather than returning a still-locked session to pg.Pool.
                destroyClient = true;
                LogError(
                    `MetadataOverrideAdvisoryLock: failed to unlock PostgreSQL advisory lock '${resource}': ${
                        unlockErr instanceof Error ? unlockErr.message : String(unlockErr)
                    }`,
                );
            } finally {
                client.release(destroyClient);
            }
        };
    } catch (err) {
        // Destroy the client on acquisition error so a broken or partially locked session never re-enters pg.Pool.
        client.release(true);
        throw err;
    }
}

/**
 * Acquires a session-scoped SQL Server `sp_getapplock` on a dedicated 1-connection pool cloned
 * from `sourcePool.config` so the lock stays pinned to one SQL session across multiple per-record
 * `RunInEntityTransaction` calls and is always released (and the session closed) in `finally`.
 */
async function acquireSqlServerSessionAdvisoryLock(
    sourcePool: SqlServerPoolLike,
    resource: string,
    timeoutMs: number,
): Promise<() => Promise<void>> {
    const PoolCtor = sourcePool.constructor as SqlServerPoolConstructor;
    const dedicatedConfig: Record<string, unknown> = {
        ...sourcePool.config,
        pool: {
            ...(sourcePool.config.pool ?? {}),
            min: 1,
            max: 1,
        },
    };
    const dedicatedPool = new PoolCtor(dedicatedConfig);
    if (typeof dedicatedPool.on === 'function') {
        dedicatedPool.on('error', (poolErr: Error) => {
            LogError(
                `MetadataOverrideAdvisoryLock: dedicated SQL Server lock pool error: ${poolErr.message}`,
            );
        });
    }
    await dedicatedPool.connect();
    try {
        // raw-pool-ok: dedicated 1-connection pool holding session-scoped sp_getapplock across nested transactions
        const request = dedicatedPool.request();
        request.input('resource', resource);
        request.input('timeoutMs', Math.max(0, Math.floor(timeoutMs)));
        const result = await request.query<{ LockResult: number }>(
            `DECLARE @res INT;
EXEC @res = sp_getapplock @Resource = @resource, @LockMode = 'Exclusive', @LockOwner = 'Session', @LockTimeout = @timeoutMs;
SELECT @res AS LockResult;`,
        );
        const lockCode = result.recordset?.[0]?.LockResult;
        if (typeof lockCode !== 'number' || lockCode < 0) {
            throw new Error(
                `Failed to acquire SQL Server session advisory lock '${resource}' (sp_getapplock returned ${String(lockCode)}).`,
            );
        }

        let released = false;
        return async () => {
            if (released) return;
            released = true;
            try {
                // raw-pool-ok: releases session-scoped sp_getapplock on dedicated 1-connection pool before close()
                const releaseReq = dedicatedPool.request();
                releaseReq.input('resource', resource);
                await releaseReq.query(
                    `EXEC sp_releaseapplock @Resource = @resource, @LockOwner = 'Session';`,
                );
            } catch (releaseErr) {
                LogError(
                    `MetadataOverrideAdvisoryLock: failed to release SQL Server applock '${resource}': ${
                        releaseErr instanceof Error ? releaseErr.message : String(releaseErr)
                    }`,
                );
            } finally {
                try {
                    await dedicatedPool.close();
                } catch {
                    // Connection teardown on release failure is best-effort.
                }
            }
        };
    } catch (err) {
        try {
            await dedicatedPool.close();
        } catch {
            // Ignore close failure on error path.
        }
        throw err;
    }
}

/**
 * Executes `work` while holding a cross-process session-scoped advisory lock on a dedicated pinned
 * connection (SQL Server `sp_getapplock` / PostgreSQL `pg_advisory_lock`).
 *
 * The lock is ALWAYS released in `finally`.
 */
export async function WithMetadataOverrideApplyLock<T>(
    provider: DatabaseProviderBase,
    work: () => Promise<T>,
    options?: {
        Resource?: string;
        TimeoutMs?: number;
        Adapter?: MetadataOverrideAdvisoryLockAdapter;
    },
): Promise<T> {
    const resource = options?.Resource ?? METADATA_OVERRIDE_APPLY_LOCK_RESOURCE;
    const timeoutMs = options?.TimeoutMs ?? METADATA_OVERRIDE_APPLY_LOCK_TIMEOUT_MS;

    let release: () => Promise<void>;
    if (options?.Adapter) {
        release = await options.Adapter.Acquire(resource, timeoutMs);
    } else {
        const rawConn = (provider as unknown as ProviderWithConnection).DatabaseConnection;
        const platform = provider.PlatformKey;
        if (platform === 'postgresql' && isPgPoolLike(rawConn)) {
            release = await acquirePostgresSessionAdvisoryLock(rawConn, resource, timeoutMs);
        } else if (platform === 'sqlserver' && isSqlServerPoolLike(rawConn)) {
            release = await acquireSqlServerSessionAdvisoryLock(rawConn, resource, timeoutMs);
        } else {
            release = await acquireInProcessMutex(resource);
        }
    }

    try {
        return await work();
    } finally {
        await release();
    }
}
