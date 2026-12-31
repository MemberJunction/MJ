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

/** Handle exposed to sync work running inside {@link RunWithAccountSyncLease}. */
export interface InboxAccountSyncLeaseHandle {
  readonly AccountID: string;
  readonly LeaseOwner: string;
  readonly ExpiresAt: Date | null;
  readonly LeaseLost: boolean;
  /** Aborted immediately whenever a lease heartbeat fails or the local expiry instant elapses (H05). */
  readonly Signal: AbortSignal;
  /** Returns `true` if heartbeat failed OR the lease TTL has already expired locally. */
  IsLeaseLost: () => boolean;
  /** Live DB fencing check renewing the lease right before committing final bookkeeping (H05). */
  AssertLeaseHeld: () => Promise<boolean>;
}

/** Options controlling {@link RunWithAccountSyncLease}. */
export interface RunWithAccountSyncLeaseOptions {
  Provider: IMetadataProvider;
  ContextUser: UserInfo;
  AccountID: string;
  LeaseOwner?: string;
  LeaseDurationSeconds?: number;
  /** When true, enforces active + non-reauth + due-time atomically inside `spInboxAcquireAccountSyncLease` (H06). */
  RequireBackgroundDue?: boolean;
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

const EXPLICIT_TEST_IN_MEMORY_LEASE_PROVIDERS = new WeakSet<IMetadataProvider>();

/**
 * Explicitly opt an in-memory unit-test double into process-local leasing when it sets
 * `ProviderType = "Database"` without extending `DatabaseProviderBase`. Production providers
 * never call this and fail closed if they cannot execute the atomic DB lease procedures (M04).
 */
export function AllowInMemoryAccountSyncLeaseForTestProvider(provider: IMetadataProvider): void {
  EXPLICIT_TEST_IN_MEMORY_LEASE_PROVIDERS.add(provider);
}

/** Fail closed if a Database-type provider lacks DatabaseProviderBase lease execution capability (M04). */
function assertLeaseProviderCapability(provider: IMetadataProvider): provider is DatabaseProviderBase {
  if (provider instanceof DatabaseProviderBase) {
    return true;
  }
  if (EXPLICIT_TEST_IN_MEMORY_LEASE_PROVIDERS.has(provider)) {
    return false;
  }
  const providerType = (provider as { ProviderType?: string }).ProviderType;
  if (providerType === 'Database') {
    throw new Error(
      'Database-backed Inbox account sync lease requires a DatabaseProviderBase instance; refusing to degrade to process-local in-memory leasing.',
    );
  }
  return false;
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
): { Renewed: boolean; ExpiresAt: Date | null } {
  const key = NormalizeUUID(accountId);
  const map = getProviderLeaseMap(provider);
  const existing = map.get(key);
  // M01 parity: refuse renewing an already-expired token even if not yet reclaimed
  if (!existing || existing.LeaseOwner !== leaseOwner || existing.ExpiresAtMs <= nowMs) {
    return { Renewed: false, ExpiresAt: null };
  }
  const nextExp = nowMs + durationSeconds * 1000;
  existing.ExpiresAtMs = nextExp;
  return { Renewed: true, ExpiresAt: new Date(nextExp) };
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
 */
export async function AcquireAccountSyncLease(
  provider: IMetadataProvider,
  contextUser: UserInfo,
  accountId: string,
  leaseOwner: string,
  leaseDurationSeconds?: number,
  now: () => Date = () => new Date(),
  requireBackgroundDue: boolean = false,
): Promise<InboxAccountSyncLeaseAcquireResult> {
  const durationSec = ClampAccountSyncLeaseDurationSeconds(leaseDurationSeconds);
  if (!assertLeaseProviderCapability(provider)) {
    return acquireInMemoryLease(provider, accountId, leaseOwner, durationSec, now().getTime());
  }
  const isPostgres = provider.PlatformKey === 'postgresql';
  const sql = buildProcCall(provider, 'spInboxAcquireAccountSyncLease', [
    'AccountID',
    'LeaseOwner',
    'LeaseDurationSeconds',
    'RequireBackgroundDue',
  ]);
  const dueArg = isPostgres ? Boolean(requireBackgroundDue) : requireBackgroundDue ? 1 : 0;
  const rows = await provider.ExecuteSQL<{
    Acquired?: number | string;
    SyncLeaseOwner?: string | null;
    SyncLeaseExpiresAt?: Date | string | null;
  }>(
    sql,
    [accountId, leaseOwner, durationSec, dueArg],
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

async function renewAccountSyncLeaseWithExpiry(
  provider: IMetadataProvider,
  contextUser: UserInfo,
  accountId: string,
  leaseOwner: string,
  durationSec: number,
  now: () => Date,
): Promise<{ Renewed: boolean; ExpiresAt: Date | null }> {
  if (!assertLeaseProviderCapability(provider)) {
    return renewInMemoryLease(provider, accountId, leaseOwner, durationSec, now().getTime());
  }
  const sql = buildProcCall(provider, 'spInboxRenewAccountSyncLease', [
    'AccountID',
    'LeaseOwner',
    'LeaseDurationSeconds',
  ]);
  const rows = await provider.ExecuteSQL<{ Renewed?: number | string; SyncLeaseExpiresAt?: Date | string | null }>(
    sql,
    [accountId, leaseOwner, durationSec],
    { isMutation: true, description: 'Inbox spInboxRenewAccountSyncLease' },
    contextUser,
  );
  const first = Array.isArray(rows) ? rows[0] : undefined;
  const renewed = Number(first?.Renewed ?? 0) === 1;
  return {
    Renewed: renewed,
    ExpiresAt: renewed ? parseOptionalDate(first?.SyncLeaseExpiresAt) : null,
  };
}

/**
 * Extends an active unexpired account sync lease ONLY when `SyncLeaseOwner` still matches `leaseOwner`.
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
  const res = await renewAccountSyncLeaseWithExpiry(provider, contextUser, accountId, leaseOwner, durationSec, now);
  return res.Renewed;
}

/**
 * Atomically releases an account sync lease ONLY when `SyncLeaseOwner` matches `leaseOwner`.
 */
export async function ReleaseAccountSyncLease(
  provider: IMetadataProvider,
  contextUser: UserInfo,
  accountId: string,
  leaseOwner: string,
): Promise<boolean> {
  if (!assertLeaseProviderCapability(provider)) {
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

interface MutableLeaseRuntimeState {
  AccountID: string;
  LeaseOwner: string;
  ExpiresAt: Date | null;
  LeaseLost: boolean;
  InFlightRenewal: Promise<void> | null;
}

function markLeaseLost(state: MutableLeaseRuntimeState, abortController: AbortController, reason: string): void {
  if (!state.LeaseLost) {
    state.LeaseLost = true;
  }
  if (!abortController.signal.aborted) {
    abortController.abort(new Error(reason));
  }
}

function isLeaseLocallyExpired(state: MutableLeaseRuntimeState, nowFn: () => Date): boolean {
  return state.ExpiresAt !== null && nowFn().getTime() >= state.ExpiresAt.getTime();
}

function startLeaseHeartbeatTimer(
  options: RunWithAccountSyncLeaseOptions,
  state: MutableLeaseRuntimeState,
  abortController: AbortController,
  durationSec: number,
  nowFn: () => Date,
): ReturnType<typeof setInterval> {
  const intervalMs = Math.max(MIN_LEASE_HEARTBEAT_INTERVAL_MS, Math.floor((durationSec * 1000) / 3));
  const timer = setInterval(() => {
    if (state.InFlightRenewal || state.LeaseLost) return;
    if (isLeaseLocallyExpired(state, nowFn)) {
      markLeaseLost(state, abortController, 'Account sync lease expired locally before renewal.');
      return;
    }
    const renewalPromise = renewAccountSyncLeaseWithExpiry(
      options.Provider,
      options.ContextUser,
      state.AccountID,
      state.LeaseOwner,
      durationSec,
      nowFn,
    )
      .then((res) => {
        if (!res.Renewed) {
          markLeaseLost(state, abortController, 'Account sync lease renewal rejected (lost or expired).');
        } else {
          if (res.ExpiresAt) {
            state.ExpiresAt = res.ExpiresAt;
          }
          void options.OnHeartbeat?.().catch(() => undefined);
        }
      })
      .catch((err) => {
        LogError(
          `Inbox account sync lease renewal error for '${state.AccountID}': ${err instanceof Error ? err.message : String(err)}`,
        );
        if (isLeaseLocallyExpired(state, nowFn)) {
          markLeaseLost(state, abortController, 'Account sync lease expired after renewal error.');
        }
      })
      .finally(() => {
        state.InFlightRenewal = null;
      });
    state.InFlightRenewal = renewalPromise;
  }, intervalMs);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }
  return timer;
}

/**
 * Acquires the atomic per-account sync lease, maintains periodic heartbeat renewals while `work`
 * executes, exposes live fencing (`IsLeaseLost()`, `AssertLeaseHeld()`, `Signal`), drains any
 * in-flight renewal, and always releases the lease token-checked in `finally` (H05, H06).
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
    Boolean(options.RequireBackgroundDue),
  );
  if (!acquired.Acquired) {
    return { Acquired: false, LeaseOwner: leaseOwner };
  }

  const abortController = new AbortController();
  const state: MutableLeaseRuntimeState = {
    AccountID: options.AccountID,
    LeaseOwner: leaseOwner,
    ExpiresAt: acquired.ExpiresAt ?? new Date(nowFn().getTime() + durationSec * 1000),
    LeaseLost: false,
    InFlightRenewal: null,
  };

  const handle: InboxAccountSyncLeaseHandle = {
    get AccountID(): string {
      return state.AccountID;
    },
    get LeaseOwner(): string {
      return state.LeaseOwner;
    },
    get ExpiresAt(): Date | null {
      return state.ExpiresAt;
    },
    get LeaseLost(): boolean {
      if (isLeaseLocallyExpired(state, nowFn)) {
        markLeaseLost(state, abortController, 'Account sync lease expired.');
      }
      return state.LeaseLost;
    },
    get Signal(): AbortSignal {
      return abortController.signal;
    },
    IsLeaseLost: (): boolean => {
      if (isLeaseLocallyExpired(state, nowFn)) {
        markLeaseLost(state, abortController, 'Account sync lease expired.');
      }
      return state.LeaseLost;
    },
    AssertLeaseHeld: async (): Promise<boolean> => {
      if (state.LeaseLost || isLeaseLocallyExpired(state, nowFn)) {
        markLeaseLost(state, abortController, 'Account sync lease lost before commit.');
        return false;
      }
      try {
        const res = await renewAccountSyncLeaseWithExpiry(
          options.Provider,
          options.ContextUser,
          state.AccountID,
          state.LeaseOwner,
          durationSec,
          nowFn,
        );
        if (!res.Renewed) {
          markLeaseLost(state, abortController, 'Account sync lease ownership lost at fencing check.');
          return false;
        }
        if (res.ExpiresAt) {
          state.ExpiresAt = res.ExpiresAt;
        }
        return true;
      } catch (err) {
        LogError(
          `Inbox account sync lease fencing check failed for '${state.AccountID}': ${err instanceof Error ? err.message : String(err)}`,
        );
        markLeaseLost(state, abortController, 'Account sync lease fencing check threw.');
        return false;
      }
    },
  };

  const heartbeatTimer = startLeaseHeartbeatTimer(options, state, abortController, durationSec, nowFn);
  try {
    const value = await work(handle);
    return { Acquired: true, LeaseOwner: leaseOwner, LeaseLost: handle.IsLeaseLost(), Value: value };
  } finally {
    clearInterval(heartbeatTimer);
    // H05: Drain any in-flight renewal BEFORE releasing so renew cannot re-extend a released lease
    if (state.InFlightRenewal) {
      await state.InFlightRenewal.catch(() => undefined);
    }
    try {
      await ReleaseAccountSyncLease(options.Provider, options.ContextUser, options.AccountID, leaseOwner);
    } catch (releaseErr) {
      LogError(
        `Inbox account sync lease release failed softly for '${options.AccountID}': ${releaseErr instanceof Error ? releaseErr.message : String(releaseErr)}`,
      );
    }
  }
}
