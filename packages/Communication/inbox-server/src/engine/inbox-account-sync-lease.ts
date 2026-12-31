import { randomUUID } from 'node:crypto';
import {
  DatabaseProviderBase,
  LogError,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import { GetGlobalObjectStore, MJGlobal, NormalizeUUID } from '@memberjunction/global';

/** Default duration of an atomic Inbox account sync lease in seconds (7 minutes). */
export const DEFAULT_INBOX_SYNC_LEASE_DURATION_SECONDS = 420; // 7m comfortably covers large incremental syncs while recovering promptly after crashes

/** Minimum allowed duration of an atomic Inbox account sync lease in seconds. */
export const MIN_INBOX_SYNC_LEASE_DURATION_SECONDS = 30; // matches spInboxAcquireAccountSyncLease minimum floor

/** Maximum allowed duration of an atomic Inbox account sync lease in seconds (1 hour). */
export const MAX_INBOX_SYNC_LEASE_DURATION_SECONDS = 3600; // matches spInboxAcquireAccountSyncLease upper ceiling

/** Minimum heartbeat renewal interval in milliseconds for active sync leases. */
const MIN_LEASE_HEARTBEAT_INTERVAL_MS = 10_000; // avoids tight DB ping loops on short test/custom leases

/** Global store key backing the in-memory lease map used only by non-SQL unit-test providers. */
const IN_MEMORY_LEASE_STORE_KEY = '___MJ_INBOX_ACCOUNT_SYNC_LEASES___';

/** Outcome returned by {@link AcquireAccountSyncLease}. */
export interface InboxAccountSyncLeaseAcquireResult {
  Acquired: boolean;
  LeaseOwner: string;
  ExpiresAt: Date | null;
}

/** Mutable handle exposed to sync work running inside {@link RunWithAccountSyncLease}. */
export interface InboxAccountSyncLeaseHandle {
  readonly AccountID: string;
  readonly LeaseOwner: string;
  readonly ExpiresAt: Date | null;
  readonly LeaseLost: boolean;
}

/** Options controlling {@link RunWithAccountSyncLease}. */
export interface RunWithAccountSyncLeaseOptions {
  Provider: IMetadataProvider;
  ContextUser: UserInfo;
  AccountID: string;
  LeaseOwner?: string;
  LeaseDurationSeconds?: number;
  OnHeartbeat?: () => Promise<void>;
  /** Optional clock override for deterministic unit testing. */
  Now?: () => Date;
}

/** Result returned by {@link RunWithAccountSyncLease}. */
export type RunWithAccountSyncLeaseResult<T> =
  | { Acquired: false; LeaseOwner: string }
  | { Acquired: true; LeaseOwner: string; LeaseLost: boolean; Value: T };

interface InMemoryLeaseEntry {
  LeaseOwner: string;
  ExpiresAtMs: number;
}

type InMemoryLeaseMap = WeakMap<IMetadataProvider, Map<string, InMemoryLeaseEntry>>;

function getInMemoryLeaseStore(): InMemoryLeaseMap {
  const store = GetGlobalObjectStore();
  let map = store[IN_MEMORY_LEASE_STORE_KEY] as InMemoryLeaseMap | undefined;
  if (!map) {
    map = new WeakMap<IMetadataProvider, Map<string, InMemoryLeaseEntry>>();
    store[IN_MEMORY_LEASE_STORE_KEY] = map;
  }
  return map;
}

function getProviderLeaseMap(provider: IMetadataProvider): Map<string, InMemoryLeaseEntry> {
  const store = getInMemoryLeaseStore();
  let map = store.get(provider);
  if (!map) {
    map = new Map<string, InMemoryLeaseEntry>();
    store.set(provider, map);
  }
  return map;
}

/** Clamp a requested lease duration (seconds) into the stored-procedure safe range `[30, 3600]`. */
export function ClampAccountSyncLeaseDurationSeconds(rawSeconds?: number): number {
  if (typeof rawSeconds !== 'number' || !Number.isFinite(rawSeconds)) {
    return DEFAULT_INBOX_SYNC_LEASE_DURATION_SECONDS;
  }
  return Math.max(
    MIN_INBOX_SYNC_LEASE_DURATION_SECONDS,
    Math.min(MAX_INBOX_SYNC_LEASE_DURATION_SECONDS, Math.floor(rawSeconds)),
  );
}

/** Generate a globally unique lease owner token tied to this process and sync invocation. */
export function CreateAccountSyncLeaseOwner(prefix: string = 'inbox-sync'): string {
  const proc = (MJGlobal.Instance.ProcessUUID || 'local').slice(0, 36);
  const safePrefix = prefix.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 24) || 'inbox-sync';
  return `${safePrefix}:${proc}:${randomUUID()}`.slice(0, 150);
}

function buildProcCall(
  provider: DatabaseProviderBase,
  procName: 'spInboxAcquireAccountSyncLease' | 'spInboxRenewAccountSyncLease' | 'spInboxReleaseAccountSyncLease',
  paramNames: ReadonlyArray<string>,
): string {
  const schema = provider.MJCoreSchemaName ?? '__mj';
  const isPostgres = provider.PlatformKey === 'postgresql';
  const placeholders = paramNames.map((name, idx) => (isPostgres ? `$${idx + 1}` : `@${name}=@p${idx}`));
  return provider.Dialect.ProcedureCallSyntax(schema, procName, placeholders);
}

function parseOptionalDate(raw: Date | string | null | undefined): Date | null {
  if (!raw) return null;
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function acquireInMemoryLease(
  provider: IMetadataProvider,
  accountId: string,
  leaseOwner: string,
  durationSeconds: number,
  nowMs: number,
): InboxAccountSyncLeaseAcquireResult {
  const key = NormalizeUUID(accountId);
  const map = getProviderLeaseMap(provider);
  const existing = map.get(key);
  if (existing && existing.ExpiresAtMs > nowMs && existing.LeaseOwner !== leaseOwner) {
    return { Acquired: false, LeaseOwner: leaseOwner, ExpiresAt: null };
  }
  const expiresAtMs = nowMs + durationSeconds * 1000;
  map.set(key, { LeaseOwner: leaseOwner, ExpiresAtMs: expiresAtMs });
  return { Acquired: true, LeaseOwner: leaseOwner, ExpiresAt: new Date(expiresAtMs) };
}

function renewInMemoryLease(
  provider: IMetadataProvider,
  accountId: string,
  leaseOwner: string,
  durationSeconds: number,
  nowMs: number,
): boolean {
  const key = NormalizeUUID(accountId);
  const map = getProviderLeaseMap(provider);
  const existing = map.get(key);
  if (!existing || existing.LeaseOwner !== leaseOwner) {
    return false;
  }
  existing.ExpiresAtMs = nowMs + durationSeconds * 1000;
  return true;
}

function releaseInMemoryLease(
  provider: IMetadataProvider,
  accountId: string,
  leaseOwner: string,
): boolean {
  const key = NormalizeUUID(accountId);
  const map = getProviderLeaseMap(provider);
  const existing = map.get(key);
  if (!existing || existing.LeaseOwner !== leaseOwner) {
    return false;
  }
  map.delete(key);
  return true;
}

/**
 * Atomically acquires the per-account database sync lease via `spInboxAcquireAccountSyncLease`
 * (`UPDATE ... OUTPUT` on SQL Server; `UPDATE ... RETURNING` on PostgreSQL).
 * Fails closed (`Acquired: false`) if another active worker or foreground request already holds
 * an unexpired lease for this account.
 */
export async function AcquireAccountSyncLease(
  provider: IMetadataProvider,
  contextUser: UserInfo,
  accountId: string,
  leaseOwner: string,
  leaseDurationSeconds?: number,
  now: () => Date = () => new Date(),
): Promise<InboxAccountSyncLeaseAcquireResult> {
  const durationSec = ClampAccountSyncLeaseDurationSeconds(leaseDurationSeconds);
  if (!(provider instanceof DatabaseProviderBase)) {
    return acquireInMemoryLease(provider, accountId, leaseOwner, durationSec, now().getTime());
  }
  const sql = buildProcCall(provider, 'spInboxAcquireAccountSyncLease', [
    'AccountID',
    'LeaseOwner',
    'LeaseDurationSeconds',
  ]);
  const rows = await provider.ExecuteSQL<{
    Acquired?: number | string;
    SyncLeaseOwner?: string | null;
    SyncLeaseExpiresAt?: Date | string | null;
  }>(
    sql,
    [accountId, leaseOwner, durationSec],
    { isMutation: true, description: 'Inbox spInboxAcquireAccountSyncLease' },
    contextUser,
  );
  const first = Array.isArray(rows) ? rows[0] : undefined;
  const acquired = Number(first?.Acquired ?? 0) === 1;
  return {
    Acquired: acquired,
    LeaseOwner: first?.SyncLeaseOwner ?? leaseOwner,
    ExpiresAt: acquired ? parseOptionalDate(first?.SyncLeaseExpiresAt) : null,
  };
}

/**
 * Extends an active account sync lease ONLY when `SyncLeaseOwner` still matches `leaseOwner`.
 * Returns `false` if the lease expired and was reclaimed by another worker (preventing lost-mutex races).
 */
export async function RenewAccountSyncLease(
  provider: IMetadataProvider,
  contextUser: UserInfo,
  accountId: string,
  leaseOwner: string,
  leaseDurationSeconds?: number,
  now: () => Date = () => new Date(),
): Promise<boolean> {
  const durationSec = ClampAccountSyncLeaseDurationSeconds(leaseDurationSeconds);
  if (!(provider instanceof DatabaseProviderBase)) {
    return renewInMemoryLease(provider, accountId, leaseOwner, durationSec, now().getTime());
  }
  const sql = buildProcCall(provider, 'spInboxRenewAccountSyncLease', [
    'AccountID',
    'LeaseOwner',
    'LeaseDurationSeconds',
  ]);
  const rows = await provider.ExecuteSQL<{ Renewed?: number | string }>(
    sql,
    [accountId, leaseOwner, durationSec],
    { isMutation: true, description: 'Inbox spInboxRenewAccountSyncLease' },
    contextUser,
  );
  return Array.isArray(rows) && Number(rows[0]?.Renewed ?? 0) === 1;
}

/**
 * Atomically releases an account sync lease ONLY when `SyncLeaseOwner` matches `leaseOwner`.
 * Safe and idempotent to call on an already-released or reclaimed lease.
 */
export async function ReleaseAccountSyncLease(
  provider: IMetadataProvider,
  contextUser: UserInfo,
  accountId: string,
  leaseOwner: string,
): Promise<boolean> {
  if (!(provider instanceof DatabaseProviderBase)) {
    return releaseInMemoryLease(provider, accountId, leaseOwner);
  }
  const sql = buildProcCall(provider, 'spInboxReleaseAccountSyncLease', ['AccountID', 'LeaseOwner']);
  const rows = await provider.ExecuteSQL<{ Released?: number | string }>(
    sql,
    [accountId, leaseOwner],
    { isMutation: true, description: 'Inbox spInboxReleaseAccountSyncLease' },
    contextUser,
  );
  return Array.isArray(rows) && Number(rows[0]?.Released ?? 0) === 1;
}

/**
 * Test-only helper allowing unit tests to simulate an expired in-memory lease takeover.
 * Has no effect on `DatabaseProviderBase` providers.
 */
export function ForceExpireInMemoryAccountSyncLeaseForTest(
  provider: IMetadataProvider,
  accountId: string,
): void {
  if (provider instanceof DatabaseProviderBase) return;
  const map = getProviderLeaseMap(provider);
  const existing = map.get(NormalizeUUID(accountId));
  if (existing) {
    existing.ExpiresAtMs = 0;
  }
}

function startLeaseHeartbeatTimer(
  options: RunWithAccountSyncLeaseOptions,
  state: { AccountID: string; LeaseOwner: string; LeaseLost: boolean },
  durationSec: number,
  nowFn: () => Date,
): ReturnType<typeof setInterval> {
  const intervalMs = Math.max(MIN_LEASE_HEARTBEAT_INTERVAL_MS, Math.floor((durationSec * 1000) / 3));
  let renewing = false;
  const timer = setInterval(() => {
    if (renewing || state.LeaseLost) return;
    renewing = true;
    void RenewAccountSyncLease(options.Provider, options.ContextUser, state.AccountID, state.LeaseOwner, durationSec, nowFn)
      .then((ok) => {
        if (!ok) {
          state.LeaseLost = true;
        } else {
          void options.OnHeartbeat?.().catch(() => undefined);
        }
      })
      .catch((err) => {
        LogError(
          `Inbox account sync lease renewal error for '${state.AccountID}': ${err instanceof Error ? err.message : String(err)}`,
        );
      })
      .finally(() => {
        renewing = false;
      });
  }, intervalMs);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }
  return timer;
}

/**
 * Acquires the atomic per-account sync lease, maintains periodic heartbeat renewals while `work`
 * executes, and always releases the lease token-checked in `finally`.
 */
export async function RunWithAccountSyncLease<T>(
  options: RunWithAccountSyncLeaseOptions,
  work: (lease: InboxAccountSyncLeaseHandle) => Promise<T>,
): Promise<RunWithAccountSyncLeaseResult<T>> {
  const leaseOwner = options.LeaseOwner?.trim() || CreateAccountSyncLeaseOwner('inbox-sync');
  const durationSec = ClampAccountSyncLeaseDurationSeconds(options.LeaseDurationSeconds);
  const nowFn = options.Now ?? (() => new Date());

  const acquired = await AcquireAccountSyncLease(
    options.Provider,
    options.ContextUser,
    options.AccountID,
    leaseOwner,
    durationSec,
    nowFn,
  );
  if (!acquired.Acquired) {
    return { Acquired: false, LeaseOwner: leaseOwner };
  }

  const state = {
    AccountID: options.AccountID,
    LeaseOwner: leaseOwner,
    ExpiresAt: acquired.ExpiresAt,
    LeaseLost: false,
  };
  const heartbeatTimer = startLeaseHeartbeatTimer(options, state, durationSec, nowFn);
  try {
    const value = await work(state);
    return { Acquired: true, LeaseOwner: leaseOwner, LeaseLost: state.LeaseLost, Value: value };
  } finally {
    clearInterval(heartbeatTimer);
    try {
      await ReleaseAccountSyncLease(options.Provider, options.ContextUser, options.AccountID, leaseOwner);
    } catch (releaseErr) {
      LogError(
        `Inbox account sync lease release failed softly for '${options.AccountID}': ${releaseErr instanceof Error ? releaseErr.message : String(releaseErr)}`,
      );
    }
  }
}
