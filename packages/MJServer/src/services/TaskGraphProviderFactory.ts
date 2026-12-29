/**
 * @fileoverview MJServer's implementation of the task-graph `ProviderFactory` seam.
 *
 * The durable dispatcher runs outside any HTTP request and executes tasks concurrently, so it must
 * never share one provider — and therefore one transaction scope and one set of entity instances —
 * across parallel work. It needs a way to mint providers on demand.
 *
 * Rather than have `@memberjunction/task-graph` import MJServer to get at that machinery (which
 * would invert the dependency: MJServer depends on task-graph, not the reverse), the package
 * declares a `ProviderFactory` interface and the host supplies an implementation. This is that
 * implementation.
 *
 * It mints exactly what the per-request path already mints — a fresh provider over the **shared
 * connection pool**, with metadata reuse — which is proven cheap at request scale and is why the
 * plan chose this mechanism rather than inventing a dispatcher-specific one. The pool remains the
 * real concurrency governor; the dispatcher's own `MaxConcurrentTasks` sits below it.
 *
 * @module @memberjunction/server
 */
import { DatabaseProviderBase, IMetadataProvider } from '@memberjunction/core';
import type { ProviderFactory } from '@memberjunction/task-graph';
import { SQLServerDataProvider, SQLServerProviderConfigData } from '@memberjunction/sqlserver-dataprovider';
import sql from 'mssql';
import { mj_core_schema } from '../config.js';

/**
 * A database provider capable of minting isolated per-task instances sharing its underlying
 * connection pool and metadata cache (e.g. `PostgreSQLDataProvider`, `SQLServerDataProvider`).
 */
export type IndependentInstanceProvider = IMetadataProvider & {
    CreateIndependentInstance(): Promise<IMetadataProvider>;
};

type ReleasableIndependentProvider = IMetadataProvider & {
    ReleaseIndependentInstance(): Promise<void>;
};

type DetachableInvalidationProvider = IMetadataProvider & {
    DetachInvalidationListeners(): void;
};

function hasReleaseIndependentInstance(
    provider: IMetadataProvider,
): provider is ReleasableIndependentProvider {
    return (
        'ReleaseIndependentInstance' in provider &&
        typeof provider.ReleaseIndependentInstance === 'function'
    );
}

function hasDetachInvalidationListeners(
    provider: IMetadataProvider,
): provider is DetachableInvalidationProvider {
    return (
        'DetachInvalidationListeners' in provider &&
        typeof provider.DetachInvalidationListeners === 'function'
    );
}

/**
 * True when `provider` overrides `DatabaseProviderBase.CreateIndependentInstance` (excluding the
 * base-class stub that throws `does not implement CreateIndependentInstance`).
 */
export function IsIndependentInstanceProvider(
    provider: IMetadataProvider | null | undefined,
): provider is IndependentInstanceProvider {
    if (typeof provider !== 'object' || provider === null || !('CreateIndependentInstance' in provider)) {
        return false;
    }
    return (
        typeof provider.CreateIndependentInstance === 'function' &&
        provider.CreateIndependentInstance !== DatabaseProviderBase.prototype.CreateIndependentInstance
    );
}

/**
 * Structural guard for an `mssql.ConnectionPool` that remains accurate even when two copies of the
 * `mssql` module are loaded in the same Node process (where `instanceof sql.ConnectionPool` fails),
 * while explicitly excluding PostgreSQL `pg.Pool` instances and compatibility wrappers.
 */
export function IsSQLServerConnectionPool(value: unknown): value is sql.ConnectionPool {
    if (value instanceof sql.ConnectionPool) {
        return true;
    }
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const candidate = value as Record<string, unknown>;
    if ('totalCount' in candidate || 'idleCount' in candidate || 'waitingCount' in candidate) {
        return false;
    }
    return (
        typeof candidate['request'] === 'function' &&
        typeof candidate['transaction'] === 'function' &&
        typeof candidate['connect'] === 'function' &&
        typeof candidate['close'] === 'function' &&
        'config' in candidate &&
        typeof candidate['config'] === 'object' &&
        candidate['config'] !== null
    );
}

/**
 * True when this host can run the durable `TaskGraphDispatcher` — either over a SQL Server
 * `sql.ConnectionPool` OR over any concrete database provider (such as `PostgreSQLDataProvider`)
 * that implements `CreateIndependentInstance()`.
 */
export function IsTaskGraphDispatcherSupported(
    pool: unknown,
    provider: IMetadataProvider | null | undefined,
): boolean {
    return IsSQLServerConnectionPool(pool) || IsIndependentInstanceProvider(provider);
}

/**
 * Creates providers for the dispatcher, one per task execution, across both SQL Server (via the
 * shared `mssql.ConnectionPool`) and PostgreSQL (via `CreateIndependentInstance()` over the shared
 * `pg.Pool`). Tracks every minted provider so {@link ReleaseProvider} rolls back abandoned
 * transactions, releases entity-event batches, and detaches invalidation listeners without closing
 * the shared pool.
 */
export class TaskGraphProviderFactory implements ProviderFactory {
    private readonly pool: sql.ConnectionPool | null;
    private readonly independentSource: IndependentInstanceProvider | null;
    private readonly minted = new WeakSet<IMetadataProvider>();

    constructor(source: sql.ConnectionPool | IndependentInstanceProvider) {
        if (IsSQLServerConnectionPool(source)) {
            this.pool = source;
            this.independentSource = null;
        } else if (IsIndependentInstanceProvider(source)) {
            this.pool = null;
            this.independentSource = source;
        } else {
            throw new Error(
                'TaskGraphProviderFactory requires a SQL Server ConnectionPool or a provider implementing CreateIndependentInstance().',
            );
        }
    }

    /**
     * A fresh provider. It carries no user and no tenant: the dispatcher runs each node as a per-task
     * clone of its user stamped with the caller's tenant context, so nothing here touches a `UserInfo`
     * (a shared one stamped here would be pinned to one tenant for the life of the process).
     */
    public async CreateProvider(): Promise<IMetadataProvider> {
        if (this.pool) {
            // `loadIfNeeded = false` (the trailing false) reuses already-loaded metadata rather than
            // re-reading it per provider — the difference between "cheap enough to do per task" and
            // "prohibitively expensive".
            const config = new SQLServerProviderConfigData(this.pool, mj_core_schema, 0, undefined, undefined, false);
            const provider = new SQLServerDataProvider();
            await provider.Config(config);
            const metadataProvider: IMetadataProvider = provider;
            this.minted.add(metadataProvider);
            return metadataProvider;
        }
        const provider = await this.independentSource!.CreateIndependentInstance();
        this.minted.add(provider);
        return provider;
    }

    /**
     * Releases a provider previously minted by {@link CreateProvider}. Safe to call more than once
     * (subsequent calls are no-ops) and safe to call with an unowned provider (ignored).
     */
    public async ReleaseProvider(provider: IMetadataProvider): Promise<void> {
        if (!this.minted.has(provider)) {
            return;
        }
        this.minted.delete(provider);
        try {
            if (hasReleaseIndependentInstance(provider)) {
                await provider.ReleaseIndependentInstance();
            }
        } finally {
            if (hasDetachInvalidationListeners(provider)) {
                provider.DetachInvalidationListeners();
            }
        }
    }
}

/** Convenience for hosts that already hold a SQL Server pool or an independent-instance provider (e.g. PostgreSQL). */
export function CreateTaskGraphProviderFactory(
    source: sql.ConnectionPool | IndependentInstanceProvider,
): ProviderFactory {
    return new TaskGraphProviderFactory(source);
}

/** Re-exported for hosts that need the concrete type. */
export type { DatabaseProviderBase };
