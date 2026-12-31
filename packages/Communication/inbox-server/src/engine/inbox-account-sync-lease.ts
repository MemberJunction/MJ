import { randomUUID } from 'node:crypto';
import {
  DatabaseProviderBase,
  LogError,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import type { MJInboxAccountEntity } from '@memberjunction/core-entities';
import { GetGlobalObjectStore, MJGlobal, NormalizeUUID } from '@memberjunction/global';
import { SanitizeInboxBackgroundSyncError } from '@memberjunction/scheduling-engine';

/** Default lease duration in seconds (7 minutes — safely covers typical full/incremental syncs). */
export const DEFAULT_INBOX_SYNC_LEASE_DURATION_SECONDS = 420; // 7-minute default account lease TTL
/** Minimum lease duration accepted by `spInboxAcquireAccountSyncLease`. */
export const MIN_INBOX_SYNC_LEASE_DURATION_SECONDS = 30; // lower floor matching stored procedure clamp
/** Maximum lease duration accepted by `spInboxAcquireAccountSyncLease`. */
export const MAX_INBOX_SYNC_LEASE_DURATION_SECONDS = 3600; // 1-hour ceiling matching stored procedure clamp
/** Heartbeat interval fraction of lease TTL (`1/3` ensures 2+ renewal windows before expiry). */
const LEASE_HEARTBEAT_FRACTION = 3; // renews at 1/3 TTL so transient blips still recover before expiry
/** Minimum heartbeat interval in milliseconds to avoid tight polling loops during short test leases. */
const MIN_LEASE_HEARTBEAT_INTERVAL_MS = 10_000; // 10s floor on background renewal timer

const IN_MEMORY_LEASE_STORE_KEY = '__mj_inbox_in_memory_account_sync_leases__';

/** Result of an atomic per-account sync lease acquisition attempt. */
export interface InboxAccountSyncLeaseAcquireResult {
  Acquired: boolean;
  LeaseOwner: string;
  ExpiresAt: Date | null;
}

/** Live handle exposed to the callback inside {@link RunWithAccountSyncLease} for fencing & abort checks. */
export interface InboxAccountSyncLeaseHandle {
  readonly LeaseOwner: string;
  readonly AbortSignal: AbortSignal;
  /** Returns `true` if lease renewal failed or the known lease expiration timestamp has passed. */
  IsLeaseLost: () => boolean;
  /**
   * Actively verifies and refreshes lease ownership in the backing store right before committing
   * durable bookkeeping or dispatching notifications (H05). Marks the handle lost & aborts on failure.
   */
  AssertLeaseHeld: () => Promise<boolean>;
}

/** Options controlling {@link RunWithAccountSyncLease}. */
export interface RunWithAccountSyncLeaseOptions {
  Provider: IMetadataProvider;
  ContextUser: UserInfo;
  AccountID: string;
  LeaseOwner?: string;
  LeaseDurationSeconds?: number;
  /** When `true`, `spInboxAcquireAccountSyncLease` atomically enforces due & non-reauth predicates (H06). */
  RequireBackgroundDue?: boolean;
  OnHeartbeat?: () => void;
  /** Optional clock override for deterministic unit testing. */
  Now?: () => Date;
}

/** Result returned by {@link RunWithAccountSyncLease}. */
export type RunWithAccountSyncLeaseResult<T> =
  | { Acquired: false; LeaseOwner: string }
  | { Acquired: true; LeaseOwner: string; LeaseLost: boolean; Value: T };

/** Parameters for atomic DB-fenced sync bookkeeping (`spInboxCommitAccountSyncBookkeeping`, R2-H03/H05/H06/H12/M16). */
/**
 * Typed error thrown inside transactional provider persistence (`upsertSyncedMessage`) or
 * ingestion stages when the account's DB sync lease has expired or been reclaimed by another
 * worker (R3-H02), guaranteeing transactional rollback and immediate abort of stale writes.
 */
export class InboxAccountSyncLeaseLostError extends Error {
  public readonly AccountID: string;
  public readonly LeaseOwner: string;

  constructor(accountId: string, leaseOwner: string, message?: string) {
    super(message ?? `Account sync lease '${leaseOwner}' is no longer held for Inbox account '${accountId}'.`);
    this.name = 'InboxAccountSyncLeaseLostError';
    this.AccountID = accountId;
    this.LeaseOwner = leaseOwner;
  }
}

/** Outcome returned by {@link ClaimReauthNotificationDelivery} (`spInboxClaimReauthNotificationDelivery`, R3-H05 / R4-H05). */
export interface ClaimReauthNotificationDeliveryResult {
  Claimed: boolean;
  ReauthEpisodeID: string | null;
  ClaimExpiresAt: Date | null;
  OwnerUserID?: string | null;
  DisplayLabel?: string | null;
  AddressOrHandle?: string | null;
  ChannelTypeID?: string | null;
  UserConnectedAccountID?: string | null;
  LastSyncError?: string | null;
}

export interface CommitAccountSyncBookkeepingParams {
  AccountID: string;
  LeaseOwner: string;
  ExpectedConfigRevision: number;
  ExpectedCursorResetRevision?: number | null;
  ExpectedConnectedAccountID?: string | null;
  ExpectedConnectedAt?: Date | null;
  CheckConnectedAccountBinding?: boolean;
  HealthStatus: MJInboxAccountEntity['HealthStatus'];
  UpdateLastSyncError?: boolean;
  LastSyncError?: string | null;
  UpdateCursor?: boolean;
  SyncCursorJSON?: string | null;
  LastSyncedAt?: Date | null;
  LastBackgroundSyncAt?: Date | null;
  UpdateNextBackgroundSyncAt?: boolean;
  NextBackgroundSyncAt?: Date | null;
  ConsecutiveSyncErrors: number;
  ProviderRetryAfterUntil?: Date | null;
  ClearProviderRetryAfter?: boolean;
  EnterReauthEpisode?: boolean;
  FallbackIntervalMinutes?: number;
  MinIntervalMinutes?: number;
  AllowUserOverride?: boolean;
  NotificationClaimSeconds?: number;
}

/** Outcome returned by {@link CommitAccountSyncBookkeeping}. */
export interface CommitAccountSyncBookkeepingResult {
  Committed: boolean;
  Reason: 'OK' | 'LEASE_LOST' | 'BINDING_CHANGED' | 'RECONNECTED' | 'NOT_FOUND' | 'INVALID_ARGS' | 'ERROR';
  ShouldSendReauthNotification: boolean;
  ResultingNextBackgroundSyncAt: Date | null;
  ReauthEpisodeID: string | null;
  /** Expiration timestamp of the exclusive notification claim acquired on episode entry (`R4-H05`). */
  ClaimExpiresAt?: Date | null;
  ErrorMessage?: string;
}

/** Parameters for atomic policy / cursor / interval update (`spInboxUpdateAccountSyncConfig`, R2-H12/M16, R3-M08/M09). */
export interface UpdateAccountSyncConfigParams {
  AccountID: string;
  UpdateSyncPolicy?: boolean;
  SyncPolicyJSON?: string | null;
  ResetCursor?: boolean;
  UpdateBgInterval?: boolean;
  BackgroundSyncIntervalMinutes?: number | null;
  UpdateIsActive?: boolean;
  IsActive?: boolean;
  UpdateNextBackgroundSyncAt?: boolean;
  NextBackgroundSyncAt?: Date | null;
  ExpectedConfigRevision?: number | null;
  /** When `true`, computes `NextBackgroundSyncAt` atomically from the live locked `LastSyncedAt` (`R4-M11`). */
  RecalculateNextSyncFromInterval?: boolean;
  DefaultIntervalMinutes?: number;
  MinIntervalMinutes?: number;
  AllowUserOverride?: boolean;
}

/** Outcome returned by {@link UpdateInboxAccountSyncConfig}. */
export interface UpdateAccountSyncConfigResult {
  Updated: boolean;
  Conflict: boolean;
  SyncConfigRevision: number;
  CursorResetRevision: number;
  NextBackgroundSyncAt: Date | null;
  ErrorMessage?: string;
}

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

interface InMemoryReauthClaimEntry {
  EpisodeID: string;
  ExpiresAtMs: number;
  Delivered: boolean;
}

const inMemoryReauthClaimsByProvider = new WeakMap<IMetadataProvider, Map<string, InMemoryReauthClaimEntry>>();

function getProviderReauthClaimMap(provider: IMetadataProvider): Map<string, InMemoryReauthClaimEntry> {
  let map = inMemoryReauthClaimsByProvider.get(provider);
  if (!map) {
    map = new Map<string, InMemoryReauthClaimEntry>();
    inMemoryReauthClaimsByProvider.set(provider, map);
  }
  return map;
}

/** Forces an in-memory test-double lease to expire immediately (unit-test helper for crash takeover tests). */
export function ForceExpireInMemoryAccountSyncLeaseForTest(provider: IMetadataProvider, accountId: string): void {
  if (provider instanceof DatabaseProviderBase) return;
  const entry = getProviderLeaseMap(provider).get(NormalizeUUID(accountId));
  if (entry) {
    entry.ExpiresAtMs = Date.now() - 1_000;
  }
}

/** Resets the in-memory test-double reauth delivery claim for `accountId` on reconnect/healthy recovery. */
export function ClearInMemoryReauthNotificationClaim(provider: IMetadataProvider, accountId: string): void {
  if (provider instanceof DatabaseProviderBase) return;
  inMemoryReauthClaimsByProvider.get(provider)?.delete(NormalizeUUID(accountId));
}

/** Forces an in-memory reauth notification claim to expire immediately (unit-test helper for R4-H05 race tests). */
export function ForceExpireInMemoryReauthClaimForTest(provider: IMetadataProvider, accountId: string): void {
  if (provider instanceof DatabaseProviderBase) return;
  const existing = inMemoryReauthClaimsByProvider.get(provider)?.get(NormalizeUUID(accountId));
  if (existing && !existing.Delivered) {
    existing.ExpiresAtMs = 0;
  }
}

const EXPLICIT_TEST_IN_MEMORY_LEASE_PROVIDERS = new WeakSet<IMetadataProvider>();

/**
 * Explicitly opt an in-memory unit-test double into process-local leasing.
 * Production providers NEVER call this — any non-`DatabaseProviderBase` provider that has not
 * been explicitly registered for unit testing fails closed (R2-H10).
 */
export function AllowInMemoryAccountSyncLeaseForTestProvider(provider: IMetadataProvider): void {
  EXPLICIT_TEST_IN_MEMORY_LEASE_PROVIDERS.add(provider);
}

/** Returns `true` when `provider` was explicitly registered as an in-memory unit-test double. */
export function IsExplicitTestInMemoryLeaseProvider(provider: IMetadataProvider): boolean {
  return EXPLICIT_TEST_IN_MEMORY_LEASE_PROVIDERS.has(provider);
}

/**
 * R2-H10: Strict fail-closed lease capability guard.
 * - `DatabaseProviderBase` -> returns `true` (executes real atomic DB stored procedures).
 * - Explicitly injected test double (`AllowInMemoryAccountSyncLeaseForTestProvider`) -> returns `false`.
 * - ANY other unrecognized provider -> throws instead of degrading to process-local leasing!
 */
function assertLeaseProviderCapability(provider: IMetadataProvider): provider is DatabaseProviderBase {
  if (provider instanceof DatabaseProviderBase) {
    return true;
  }
  if (EXPLICIT_TEST_IN_MEMORY_LEASE_PROVIDERS.has(provider)) {
    return false;
  }
  throw new Error(
    'Inbox account sync lease requires a DatabaseProviderBase instance; refusing to degrade to process-local in-memory leasing.',
  );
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

type GuardedInboxSyncProcName =
  | 'spInboxAcquireAccountSyncLease'
  | 'spInboxRenewAccountSyncLease'
  | 'spInboxReleaseAccountSyncLease'
  | 'spInboxAssertAccountSyncLeaseHeld'
  | 'spInboxCommitAccountSyncBookkeeping'
  | 'spInboxClaimReauthNotificationDelivery'
  | 'spInboxAssertReauthClaimHeld'
  | 'spInboxMarkReauthNotificationDelivered'
  | 'spInboxResetAccountAfterReconnect'
  | 'spInboxUpdateAccountSyncConfig';

function buildProcCall(
  provider: DatabaseProviderBase,
  procName: GuardedInboxSyncProcName,
  paramNames: ReadonlyArray<string>,
): string {
  const schema = provider.MJCoreSchemaName ?? '__mj';
  const isPostgres = provider.PlatformKey === 'postgresql';
  const placeholders = paramNames.map((name, idx) => (isPostgres ? `$${idx + 1}` : `@${name}=@p${idx}`));
  return provider.Dialect.ProcedureCallSyntax(schema, procName, placeholders);
}

function toDbBit(provider: DatabaseProviderBase, val: boolean | undefined): boolean | number {
  const boolVal = Boolean(val);
  return provider.PlatformKey === 'postgresql' ? boolVal : boolVal ? 1 : 0;
}

/**
 * Serializes JS Date values as exact ISO-8601 UTC strings so SQL Server (`mssql`/`tedious`)
 * parses them into `DATETIMEOFFSET` without local-timezone shifts or 1/300s `DATETIME` rounding,
 * and PostgreSQL parses them cleanly into `TIMESTAMPTZ`.
 */
function toDbTimestampParam(value?: Date | null): string | null {
  return value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString() : null;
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

/** Verifies whether `leaseOwner` still holds an active unexpired in-memory test lease (R2-H03 test parity). */
export function IsInMemoryAccountSyncLeaseHeld(
  provider: IMetadataProvider,
  accountId: string,
  leaseOwner: string,
  nowMs: number = Date.now(),
): boolean {
  if (provider instanceof DatabaseProviderBase) return true;
  const map = getProviderLeaseMap(provider);
  const existing = map.get(NormalizeUUID(accountId));
  return Boolean(existing && existing.LeaseOwner === leaseOwner && existing.ExpiresAtMs > nowMs);
}

/**
 * Atomically acquires the per-account database sync lease via `spInboxAcquireAccountSyncLease`
 * (bounded 5s lock timeout, explicit row lock + post-lock wall-clock evaluation on SQL Server & PG).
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
  const sql = buildProcCall(provider, 'spInboxAcquireAccountSyncLease', [
    'AccountID',
    'LeaseOwner',
    'LeaseDurationSeconds',
    'RequireBackgroundDue',
  ]);
  const rows = await provider.ExecuteSQL<{
    Acquired?: number | string;
    SyncLeaseOwner?: string | null;
    SyncLeaseExpiresAt?: Date | string | null;
  }>(
    sql,
    [accountId, leaseOwner, durationSec, toDbBit(provider, requireBackgroundDue)],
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

/** Extends an active unexpired account sync lease ONLY when `SyncLeaseOwner` still matches `leaseOwner`. */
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

/** Atomically releases an account sync lease ONLY when `SyncLeaseOwner` matches `leaseOwner`. */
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
 * Atomically commits final sync bookkeeping inside a locked DB transaction conditioned on
 * active lease ownership, config revision, reconnect generation, and provider cooldowns
 * (`spInboxCommitAccountSyncBookkeeping`, R2-H03/H05/H06/H12/M16).
 */
/**
 * Verifies inside the caller's active `RunInEntityTransaction` that `leaseOwner` still holds
 * an unexpired DB sync lease on `accountId`, attaching an `UPDLOCK, ROWLOCK` / `FOR UPDATE` row
 * lock so stale workers cannot commit thread/message writes after lease replacement (R3-H02).
 */
export async function AssertAccountSyncLeaseHeldInTransaction(
  provider: IMetadataProvider,
  contextUser: UserInfo,
  accountId: string,
  leaseOwner: string,
  nowMs: number = Date.now(),
): Promise<boolean> {
  if (!accountId || !leaseOwner) return false;
  if (!(provider instanceof DatabaseProviderBase)) {
    return IsInMemoryAccountSyncLeaseHeld(provider, accountId, leaseOwner, nowMs);
  }
  const sql = buildProcCall(provider, 'spInboxAssertAccountSyncLeaseHeld', ['AccountID', 'LeaseOwner']);
  const rows = await provider.ExecuteSQL<{ Held?: number | string }>(
    sql,
    [accountId, leaseOwner],
    { isMutation: true, description: 'Inbox spInboxAssertAccountSyncLeaseHeld' },
    contextUser,
  );
  return Array.isArray(rows) && Number(rows[0]?.Held ?? 0) === 1;
}

export async function CommitAccountSyncBookkeeping(
  provider: IMetadataProvider,
  contextUser: UserInfo,
  params: CommitAccountSyncBookkeepingParams,
): Promise<CommitAccountSyncBookkeepingResult> {
  if (!(provider instanceof DatabaseProviderBase)) {
    throw new Error('CommitAccountSyncBookkeeping stored procedure requires a DatabaseProviderBase instance.');
  }
  const sql = buildProcCall(provider, 'spInboxCommitAccountSyncBookkeeping', [
    'AccountID',
    'LeaseOwner',
    'ExpectedConfigRevision',
    'ExpectedConnectedAccountID',
    'ExpectedConnectedAt',
    'HealthStatus',
    'UpdateLastSyncError',
    'LastSyncError',
    'UpdateCursor',
    'SyncCursorJSON',
    'LastSyncedAt',
    'LastBackgroundSyncAt',
    'UpdateNextBackgroundSyncAt',
    'NextBackgroundSyncAt',
    'ConsecutiveSyncErrors',
    'ProviderRetryAfterUntil',
    'ClearProviderRetryAfter',
    'EnterReauthEpisode',
    'FallbackIntervalMinutes',
    'MinIntervalMinutes',
    'ExpectedCursorResetRevision',
    'AllowUserOverride',
    'NotificationClaimSeconds',
    'CheckConnectedAccountBinding',
  ]);
  const rows = await provider.ExecuteSQL<{
    Committed?: number | string;
    Reason?: string | null;
    ShouldSendReauthNotification?: number | string;
    ResultingNextBackgroundSyncAt?: Date | string | null;
    ReauthEpisodeID?: string | null;
    ClaimExpiresAt?: Date | string | null;
  }>(
    sql,
    [
      params.AccountID,
      params.LeaseOwner,
      Math.max(0, Math.floor(params.ExpectedConfigRevision || 0)),
      params.ExpectedConnectedAccountID ?? null,
      toDbTimestampParam(params.ExpectedConnectedAt),
      params.HealthStatus,
      toDbBit(provider, params.UpdateLastSyncError),
      params.LastSyncError ?? null,
      toDbBit(provider, params.UpdateCursor),
      params.SyncCursorJSON ?? null,
      toDbTimestampParam(params.LastSyncedAt),
      toDbTimestampParam(params.LastBackgroundSyncAt),
      toDbBit(provider, params.UpdateNextBackgroundSyncAt),
      toDbTimestampParam(params.NextBackgroundSyncAt),
      Math.max(0, Math.floor(params.ConsecutiveSyncErrors || 0)),
      toDbTimestampParam(params.ProviderRetryAfterUntil),
      toDbBit(provider, params.ClearProviderRetryAfter),
      toDbBit(provider, params.EnterReauthEpisode),
      Math.max(1, Math.floor(params.FallbackIntervalMinutes ?? 5)),
      Math.max(1, Math.floor(params.MinIntervalMinutes ?? 5)),
      params.ExpectedCursorResetRevision !== undefined && params.ExpectedCursorResetRevision !== null
        ? Math.max(0, Math.floor(params.ExpectedCursorResetRevision))
        : null,
      toDbBit(provider, params.AllowUserOverride ?? true),
      Math.max(30, Math.min(900, Math.floor(params.NotificationClaimSeconds ?? 120))),
      toDbBit(provider, params.CheckConnectedAccountBinding ?? true),
    ],
    { isMutation: true, description: 'Inbox spInboxCommitAccountSyncBookkeeping' },
    contextUser,
  );
  const first = Array.isArray(rows) ? rows[0] : undefined;
  const committed = Number(first?.Committed ?? 0) === 1;
  const rawReason = String(first?.Reason ?? (committed ? 'OK' : 'ERROR'));
  const reason: CommitAccountSyncBookkeepingResult['Reason'] =
    rawReason === 'OK' ||
    rawReason === 'LEASE_LOST' ||
    rawReason === 'BINDING_CHANGED' ||
    rawReason === 'RECONNECTED' ||
    rawReason === 'NOT_FOUND' ||
    rawReason === 'INVALID_ARGS'
      ? rawReason
      : 'ERROR';
  const ep = typeof first?.ReauthEpisodeID === 'string' && first.ReauthEpisodeID.trim().length > 0
    ? first.ReauthEpisodeID.trim()
    : null;
  return {
    Committed: committed,
    Reason: reason,
    ShouldSendReauthNotification: Number(first?.ShouldSendReauthNotification ?? 0) === 1,
    ResultingNextBackgroundSyncAt: parseOptionalDate(first?.ResultingNextBackgroundSyncAt),
    ReauthEpisodeID: ep,
    ClaimExpiresAt: parseOptionalDate(first?.ClaimExpiresAt),
  };
}

/**
 * Atomically claims exclusive delivery rights for a pending reauth notification with an expiring TTL
 * (`spInboxClaimReauthNotificationDelivery`, R3-H05) so overlapping reconcilers can never double-send.
 */
export async function ClaimReauthNotificationDelivery(
  provider: IMetadataProvider,
  contextUser: UserInfo,
  accountId: string,
  claimDurationSeconds: number = 120,
  nowMs: number = Date.now(),
  expectedEpisodeId?: string | null,
): Promise<ClaimReauthNotificationDeliveryResult> {
  const safeSec = Math.max(30, Math.min(900, Math.floor(claimDurationSeconds || 120)));
  const normalizedExpectedEp = expectedEpisodeId?.trim() || null;
  if (!(provider instanceof DatabaseProviderBase)) {
    const map = getProviderReauthClaimMap(provider);
    const key = NormalizeUUID(accountId);
    const existing = map.get(key);
    if (existing && (existing.Delivered || existing.ExpiresAtMs > nowMs)) {
      return { Claimed: false, ReauthEpisodeID: null, ClaimExpiresAt: null };
    }
    if (existing && normalizedExpectedEp && existing.EpisodeID.toLowerCase() !== normalizedExpectedEp.toLowerCase()) {
      return { Claimed: false, ReauthEpisodeID: null, ClaimExpiresAt: null };
    }
    const episodeId = existing?.EpisodeID ?? normalizedExpectedEp ?? randomUUID();
    const expMs = nowMs + safeSec * 1000;
    map.set(key, { EpisodeID: episodeId, ExpiresAtMs: expMs, Delivered: false });
    return { Claimed: true, ReauthEpisodeID: episodeId, ClaimExpiresAt: new Date(expMs) };
  }
  const sql = buildProcCall(provider, 'spInboxClaimReauthNotificationDelivery', [
    'AccountID',
    'ClaimDurationSeconds',
    'ExpectedEpisodeID',
  ]);
  const rows = await provider.ExecuteSQL<{
    Claimed?: number | string;
    ReauthEpisodeID?: string | null;
    ClaimExpiresAt?: Date | string | null;
    OwnerUserID?: string | null;
    DisplayLabel?: string | null;
    AddressOrHandle?: string | null;
    ChannelTypeID?: string | null;
    UserConnectedAccountID?: string | null;
    LastSyncError?: string | null;
  }>(
    sql,
    [accountId, safeSec, normalizedExpectedEp],
    { isMutation: true, description: 'Inbox spInboxClaimReauthNotificationDelivery' },
    contextUser,
  );
  const first = Array.isArray(rows) ? rows[0] : undefined;
  const claimed = Number(first?.Claimed ?? 0) === 1;
  const ep = typeof first?.ReauthEpisodeID === 'string' && first.ReauthEpisodeID.trim().length > 0
    ? first.ReauthEpisodeID.trim()
    : null;
  return {
    Claimed: claimed,
    ReauthEpisodeID: claimed ? ep : null,
    ClaimExpiresAt: claimed ? parseOptionalDate(first?.ClaimExpiresAt) : null,
    OwnerUserID: claimed ? (first?.OwnerUserID ?? null) : null,
    DisplayLabel: claimed ? (first?.DisplayLabel ?? null) : null,
    AddressOrHandle: claimed ? (first?.AddressOrHandle ?? null) : null,
    ChannelTypeID: claimed ? (first?.ChannelTypeID ?? null) : null,
    UserConnectedAccountID: claimed ? (first?.UserConnectedAccountID ?? null) : null,
    LastSyncError: claimed ? (first?.LastSyncError ?? null) : null,
  };
}

/**
 * Verifies inside the caller's active `RunInEntityTransaction` that this worker's exact reauth
 * notification claim (`expectedEpisodeId` + `expectedClaimExpiresAt`) is still live, unnotified,
 * and not superseded by reconnection (`spInboxAssertReauthClaimHeld`, R4-H05).
 */
export async function AssertReauthNotificationClaimHeldInTransaction(
  provider: IMetadataProvider,
  contextUser: UserInfo,
  accountId: string,
  expectedEpisodeId: string,
  expectedClaimExpiresAt: Date,
  nowMs: number = Date.now(),
): Promise<boolean> {
  if (!accountId || !expectedEpisodeId || !(expectedClaimExpiresAt instanceof Date) || !Number.isFinite(expectedClaimExpiresAt.getTime())) {
    return false;
  }
  if (!(provider instanceof DatabaseProviderBase)) {
    const map = inMemoryReauthClaimsByProvider.get(provider);
    const existing = map?.get(NormalizeUUID(accountId));
    if (!existing || existing.Delivered) return false;
    if (existing.EpisodeID.toLowerCase() !== expectedEpisodeId.toLowerCase()) return false;
    return existing.ExpiresAtMs === expectedClaimExpiresAt.getTime() && existing.ExpiresAtMs > nowMs;
  }
  const sql = buildProcCall(provider, 'spInboxAssertReauthClaimHeld', [
    'AccountID',
    'ExpectedEpisodeID',
    'ExpectedClaimExpiresAt',
  ]);
  const rows = await provider.ExecuteSQL<{ Held?: number | string }>(
    sql,
    [accountId, expectedEpisodeId, toDbTimestampParam(expectedClaimExpiresAt)],
    { isMutation: true, description: 'Inbox spInboxAssertReauthClaimHeld' },
    contextUser,
  );
  return Array.isArray(rows) && Number(rows[0]?.Held ?? 0) === 1;
}

/**
 * Atomically marks a reauth notification as delivered ONLY if the account is STILL in
 * `'Reauth Required'`, unnotified, AND still on the exact immutable `expectedEpisodeId`
 * (`spInboxMarkReauthNotificationDelivered`, R2-H05, R3-H05).
 */
export async function MarkReauthNotificationDelivered(
  provider: IMetadataProvider,
  contextUser: UserInfo,
  accountId: string,
  expectedEpisodeId: string,
  expectedConnectedAccountId?: string | null,
): Promise<boolean> {
  if (!accountId || !expectedEpisodeId) return false;
  if (!(provider instanceof DatabaseProviderBase)) {
    const map = getProviderReauthClaimMap(provider);
    const key = NormalizeUUID(accountId);
    const existing = map.get(key);
    if (existing && existing.EpisodeID.toLowerCase() !== expectedEpisodeId.toLowerCase()) {
      return false;
    }
    if (existing && existing.Delivered) {
      return false;
    }
    map.set(key, { EpisodeID: expectedEpisodeId, ExpiresAtMs: 0, Delivered: true });
    return true;
  }
  const sql = buildProcCall(provider, 'spInboxMarkReauthNotificationDelivered', [
    'AccountID',
    'ExpectedEpisodeID',
    'ExpectedConnectedAccountID',
  ]);
  const rows = await provider.ExecuteSQL<{ Marked?: number | string }>(
    sql,
    [accountId, expectedEpisodeId, expectedConnectedAccountId ?? null],
    { isMutation: true, description: 'Inbox spInboxMarkReauthNotificationDelivered' },
    contextUser,
  );
  return Array.isArray(rows) && Number(rows[0]?.Marked ?? 0) === 1;
}

/**
 * Atomically clears reauth pause/notification state on a linked Inbox account after verified
 * `MJ: User Connected Accounts` reconnection (`spInboxResetAccountAfterReconnect`, R2-H06/H07, R3-H07).
 * Verifies binding equality, strictly newer `ConnectedAt` generation, and optional `expectedEpisodeId`
 * under the DB row lock, while preserving any active `ProviderRetryAfterUntil` cooldown.
 */
export async function ResetInboxAccountAfterReconnect(
  provider: IMetadataProvider,
  contextUser: UserInfo,
  accountId: string,
  connectedAccountId: string,
  expectedEpisodeId?: string | null,
): Promise<boolean> {
  if (!(provider instanceof DatabaseProviderBase)) {
    ClearInMemoryReauthNotificationClaim(provider, accountId);
    return false;
  }
  const sql = buildProcCall(provider, 'spInboxResetAccountAfterReconnect', [
    'AccountID',
    'ConnectedAccountID',
    'ExpectedEpisodeID',
  ]);
  const rows = await provider.ExecuteSQL<{ Reset?: number | string }>(
    sql,
    [accountId, connectedAccountId, expectedEpisodeId ?? null],
    { isMutation: true, description: 'Inbox spInboxResetAccountAfterReconnect' },
    contextUser,
  );
  return Array.isArray(rows) && Number(rows[0]?.Reset ?? 0) === 1;
}

/**
 * Atomically updates account sync policy, cursor reset, active flag, and background sync interval,
 * incrementing `SyncConfigRevision` (and `CursorResetRevision` strictly on cursor reset), checking
 * optional optimistic `ExpectedConfigRevision`, and preserving active `ProviderRetryAfterUntil`
 * cooldowns (`spInboxUpdateAccountSyncConfig`, R2-H12/M16, R3-M08/M09).
 */
export async function UpdateInboxAccountSyncConfig(
  provider: IMetadataProvider,
  contextUser: UserInfo,
  params: UpdateAccountSyncConfigParams,
): Promise<UpdateAccountSyncConfigResult> {
  if (!(provider instanceof DatabaseProviderBase)) {
    throw new Error('UpdateInboxAccountSyncConfig stored procedure requires a DatabaseProviderBase instance.');
  }
  const sql = buildProcCall(provider, 'spInboxUpdateAccountSyncConfig', [
    'AccountID',
    'UpdateSyncPolicy',
    'SyncPolicyJSON',
    'ResetCursor',
    'UpdateBgInterval',
    'BackgroundSyncIntervalMinutes',
    'UpdateIsActive',
    'IsActive',
    'UpdateNextBackgroundSyncAt',
    'NextBackgroundSyncAt',
    'ExpectedConfigRevision',
    'RecalculateNextSyncFromInterval',
    'DefaultIntervalMinutes',
    'MinIntervalMinutes',
    'AllowUserOverride',
  ]);
  const rows = await provider.ExecuteSQL<{
    Updated?: number | string;
    Conflict?: number | string;
    SyncConfigRevision?: number | string;
    CursorResetRevision?: number | string;
    NextBackgroundSyncAt?: Date | string | null;
  }>(
    sql,
    [
      params.AccountID,
      toDbBit(provider, params.UpdateSyncPolicy),
      params.SyncPolicyJSON ?? null,
      toDbBit(provider, params.ResetCursor),
      toDbBit(provider, params.UpdateBgInterval),
      params.BackgroundSyncIntervalMinutes ?? null,
      toDbBit(provider, params.UpdateIsActive),
      params.IsActive !== undefined ? toDbBit(provider, params.IsActive) : null,
      toDbBit(provider, params.UpdateNextBackgroundSyncAt),
      toDbTimestampParam(params.NextBackgroundSyncAt),
      params.ExpectedConfigRevision !== undefined && params.ExpectedConfigRevision !== null
        ? Math.max(0, Math.floor(params.ExpectedConfigRevision))
        : null,
      toDbBit(provider, params.RecalculateNextSyncFromInterval),
      Math.max(1, Math.floor(params.DefaultIntervalMinutes ?? 5)),
      Math.max(1, Math.floor(params.MinIntervalMinutes ?? 1)),
      toDbBit(provider, params.AllowUserOverride ?? true),
    ],
    { isMutation: true, description: 'Inbox spInboxUpdateAccountSyncConfig' },
    contextUser,
  );
  const first = Array.isArray(rows) ? rows[0] : undefined;
  return {
    Updated: Number(first?.Updated ?? 0) === 1,
    Conflict: Number(first?.Conflict ?? 0) === 1,
    SyncConfigRevision: Number(first?.SyncConfigRevision ?? 0),
    CursorResetRevision: Number(first?.CursorResetRevision ?? 0),
    NextBackgroundSyncAt: parseOptionalDate(first?.NextBackgroundSyncAt),
  };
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
  const intervalMs = Math.max(
    MIN_LEASE_HEARTBEAT_INTERVAL_MS,
    Math.floor((durationSec * 1000) / LEASE_HEARTBEAT_FRACTION),
  );
  const timer = setInterval(() => {
    if (state.LeaseLost || state.InFlightRenewal) {
      return;
    }
    const renewalPromise = (async () => {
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
          markLeaseLost(state, abortController, `Sync lease lost for Inbox account '${state.AccountID}'.`);
          return;
        }
        if (res.ExpiresAt) {
          state.ExpiresAt = res.ExpiresAt;
        }
        if (options.OnHeartbeat) {
          try {
            await Promise.resolve(options.OnHeartbeat());
          } catch (hbErr) {
            const safeHbErr = SanitizeInboxBackgroundSyncError(hbErr instanceof Error ? hbErr.message : String(hbErr));
            LogError(`Inbox account sync lease OnHeartbeat callback failed for account '${state.AccountID}': ${safeHbErr}`);
          }
        }
      } catch (err) {
        const safeErr = SanitizeInboxBackgroundSyncError(err instanceof Error ? err.message : String(err));
        LogError(
          `Inbox account sync lease renewal failed for account '${state.AccountID}': ${safeErr}`,
        );
        if (isLeaseLocallyExpired(state, nowFn)) {
          markLeaseLost(state, abortController, `Sync lease expired during renewal failure for account '${state.AccountID}'.`);
        }
      } finally {
        state.InFlightRenewal = null;
      }
    })();
    state.InFlightRenewal = renewalPromise;
  }, intervalMs);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }
  return timer;
}

/**
 * Executes `work` strictly while holding the atomic per-account DB sync lease.
 * Renews the lease on a heartbeat timer, propagates an `AbortSignal` on lease loss,
 * drains any in-flight renewal before release, and always releases cleanly on completion (R2-H03).
 */
export async function RunWithAccountSyncLease<T>(
  options: RunWithAccountSyncLeaseOptions,
  work: (lease: InboxAccountSyncLeaseHandle) => Promise<T>,
): Promise<RunWithAccountSyncLeaseResult<T>> {
  const leaseOwner = options.LeaseOwner?.trim() || CreateAccountSyncLeaseOwner();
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
    ExpiresAt: acquired.ExpiresAt,
    LeaseLost: false,
    InFlightRenewal: null,
  };

  const handle: InboxAccountSyncLeaseHandle = {
    LeaseOwner: leaseOwner,
    AbortSignal: abortController.signal,
    IsLeaseLost: () => {
      if (state.LeaseLost) return true;
      if (isLeaseLocallyExpired(state, nowFn)) {
        markLeaseLost(state, abortController, `Sync lease expired for Inbox account '${state.AccountID}'.`);
        return true;
      }
      return false;
    },
    AssertLeaseHeld: async () => {
      if (handle.IsLeaseLost()) return false;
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
          markLeaseLost(state, abortController, `Sync lease ownership verification failed for Inbox account '${state.AccountID}'.`);
          return false;
        }
        if (res.ExpiresAt) {
          state.ExpiresAt = res.ExpiresAt;
        }
        return true;
      } catch (err) {
        const safeErr = SanitizeInboxBackgroundSyncError(err instanceof Error ? err.message : String(err));
        LogError(
          `Inbox account sync lease verification error for account '${state.AccountID}': ${safeErr}`,
        );
        markLeaseLost(state, abortController, `Sync lease verification errored for Inbox account '${state.AccountID}'.`);
        return false;
      }
    },
  };

  const timer = startLeaseHeartbeatTimer(options, state, abortController, durationSec, nowFn);
  try {
    const value = await work(handle);
    return { Acquired: true, LeaseOwner: leaseOwner, LeaseLost: state.LeaseLost, Value: value };
  } finally {
    clearInterval(timer);
    if (state.InFlightRenewal) {
      await state.InFlightRenewal.catch(() => undefined);
    }
    try {
      await ReleaseAccountSyncLease(options.Provider, options.ContextUser, options.AccountID, leaseOwner);
    } catch (err) {
      const safeErr = SanitizeInboxBackgroundSyncError(err instanceof Error ? err.message : String(err));
      LogError(
        `Inbox account sync lease release failed for account '${options.AccountID}': ${safeErr}`,
      );
    }
  }
}
