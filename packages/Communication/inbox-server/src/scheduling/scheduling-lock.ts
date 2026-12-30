import {
  DatabaseProviderBase,
  Metadata,
  RunInEntityTransaction,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import { NormalizeUUID } from '@memberjunction/global';

const SCHEDULING_LOCK_TIMEOUT_MS = 10_000; // 10s sp_getapplock wait timeout serializing concurrent host/event bookings

interface SqlExecutorProvider {
  ExecuteSQL<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
    options?: { isMutation?: boolean; ignoreLogging?: boolean },
    contextUser?: UserInfo,
  ): Promise<T[]>;
  PlatformKey?: string;
  CreateIndependentInstance?: () => IMetadataProvider | Promise<IMetadataProvider>;
}

function asSqlExecutor(provider: IMetadataProvider): SqlExecutorProvider | null {
  const candidate = provider as unknown as Partial<SqlExecutorProvider>;
  return typeof candidate.ExecuteSQL === 'function' ? (candidate as SqlExecutorProvider) : null;
}

function isPostgresProvider(provider: IMetadataProvider): boolean {
  if (provider instanceof DatabaseProviderBase) {
    return provider.PlatformKey === 'postgresql';
  }
  const candidate = provider as unknown as { PlatformKey?: string };
  return candidate.PlatformKey === 'postgresql';
}

/**
 * Returns an isolated independent provider instance when supported (preventing nested savepoint sharing
 * on shared providers per Opus 5.6 Critical Fix #6), falling back cleanly to the caller's provider.
 */
export async function ResolveIndependentSchedulingProvider(provider?: IMetadataProvider): Promise<IMetadataProvider> {
  const base = provider ?? Metadata.Provider;
  const candidate = base as unknown as Partial<SqlExecutorProvider>;
  if (typeof candidate.CreateIndependentInstance === 'function') {
    return await candidate.CreateIndependentInstance();
  }
  return base;
}

/**
 * Builds deterministic, sorted lock resource keys for hosts (and optional event type)
 * so concurrent multi-host bookings acquire locks in strictly ascending order, preventing deadlocks.
 */
export function BuildSortedSchedulingLockKeys(hostUserIDs: readonly string[], eventTypeID?: string | null): string[] {
  const keys = new Set<string>();
  for (const id of hostUserIDs) {
    const norm = NormalizeUUID(id);
    if (norm) {
      keys.add(`mj:sched:host:${norm}`);
    }
  }
  if (eventTypeID) {
    const normEvent = NormalizeUUID(eventTypeID);
    if (normEvent) {
      keys.add(`mj:sched:event:${normEvent}`);
    }
  }
  return Array.from(keys).sort((a, b) => a.localeCompare(b));
}

/**
 * Acquires a transaction-scoped exclusive lock for a single resource key using:
 * - `pg_advisory_xact_lock(hashtextextended($1, 0))` on PostgreSQL
 * - `sp_getapplock @LockMode='Exclusive', @LockOwner='Transaction'` on SQL Server
 */
export async function AcquireSchedulingResourceLockInTx(
  resourceKey: string,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<void> {
  const exec = asSqlExecutor(provider);
  if (!exec) {
    return;
  }
  if (isPostgresProvider(provider)) {
    await exec.ExecuteSQL(
      `SELECT set_config('lock_timeout', '${SCHEDULING_LOCK_TIMEOUT_MS}ms', true)`,
      [],
      { isMutation: true, ignoreLogging: true },
      contextUser,
    );
    await exec.ExecuteSQL(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      [resourceKey],
      { isMutation: true, ignoreLogging: true },
      contextUser,
    );
    return;
  }
  const rows = await exec.ExecuteSQL<{ LockResult?: number }>(
    `DECLARE @lockRc INT; EXEC @lockRc = sp_getapplock @Resource = @p0, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = ${SCHEDULING_LOCK_TIMEOUT_MS}; SELECT @lockRc AS LockResult;`,
    [resourceKey],
    { isMutation: true, ignoreLogging: true },
    contextUser,
  );
  const rc = Number(rows?.[0]?.LockResult ?? -999);
  if (!Number.isFinite(rc) || rc < 0) {
    throw new Error(`Scheduling lock acquisition failed for '${resourceKey}' (sp_getapplock rc=${rc}).`);
  }
}

/**
 * Executes `work` inside an isolated entity transaction holding sorted exclusive locks
 * across all participating hosts (and optional event type).
 */
export async function RunWithSortedSchedulingLocks<T>(
  options: {
    HostUserIDs: readonly string[];
    EventTypeID?: string | null;
    ContextUser: UserInfo;
    Provider?: IMetadataProvider;
  },
  work: (txProvider: IMetadataProvider) => Promise<T>,
): Promise<T> {
  const txProvider = await ResolveIndependentSchedulingProvider(options.Provider);
  const lockKeys = BuildSortedSchedulingLockKeys(options.HostUserIDs, options.EventTypeID);

  const txCapable = txProvider as IMetadataProvider & {
    SupportsEntityTransactions?: boolean;
    BeginEntityTransaction?: () => Promise<import('@memberjunction/core').EntityTransactionScope>;
  };
  return RunInEntityTransaction(txCapable, async () => {
    for (const key of lockKeys) {
      await AcquireSchedulingResourceLockInTx(key, options.ContextUser, txProvider);
    }
    return work(txProvider);
  });
}
