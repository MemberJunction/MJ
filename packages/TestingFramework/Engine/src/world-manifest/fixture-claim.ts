/**
 * @fileoverview Atomic mutex-style world fixture claiming (`world.claim()` and `world.claimGraph()`).
 * Provides in-memory and cross-process POSIX exclusive-lockfile stores, and re-exports
 * core contracts, error types, client facade, and dual-dialect SQL builders/store.
 * @module @memberjunction/testing-engine
 */

import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type {
    WorldClaimGraphNodeSpec,
    WorldClaimHandle,
    WorldClaimOptions,
    WorldClaimPredicates,
    WorldClaimRecord,
} from '@memberjunction/testing-engine-base';
import {
    ApplyClaimTransition,
    ApplyTerminalTransition,
    BuildClaimHandle,
    ClaimGraphFromMap,
    CloneRecord,
    CountMutablePoolSize,
    DEFAULT_WORLD_CLAIM_LEASE_MS,
    FindEligibleInMap,
    MakeRecordKey,
    MergePoolRegistration,
    ResolveClaimOptions,
    WorldPoolExhaustedError,
    WorldReadOnlyFixtureError,
    type WorldFixtureClaimStore,
} from './fixture-claim-core';

export {
    CreateWorldClaimClient,
    DEFAULT_WORLD_CLAIM_LEASE_MS,
    WorldClaimTokenError,
    WorldPoolExhaustedError,
    WorldReadOnlyFixtureError,
    type WorldFixtureClaimStore,
} from './fixture-claim-core';

export {
    BuildClaimSql,
    BuildClaimTableDdl,
    DEFAULT_WORLD_CLAIM_TABLE_NAME,
    SqlFixtureClaimStore,
    type BuildClaimSqlOptions,
    type BuiltClaimSqlQuery,
    type SqlClaimParameterValue,
    type SqlClaimQueryExecutor,
    type SqlClaimRow,
    type SqlDialect,
    type SqlFixtureClaimStoreOptions,
} from './sql-fixture-claim';

/** Default timeout waiting to acquire the cross-process lockfile. */
const DEFAULT_FILE_LOCK_TIMEOUT_MS = 10_000; // 10s ceiling for cross-process lock contention before failing loudly

/** Default age after which an abandoned lockfile is treated as stale and eligible for recovery. */
const DEFAULT_FILE_STALE_LOCK_MS = 30_000; // 30s threshold assuming the original worker crashed without releasing

/** Default initial exponential backoff delay between lockfile acquisition retries. */
const DEFAULT_FILE_RETRY_BASE_MS = 5; // 5ms initial retry delay to resolve quick contention without busy-spinning

/** Default ceiling for exponential backoff delay between lockfile acquisition retries. */
const DEFAULT_FILE_RETRY_MAX_MS = 50; // 50ms backoff cap to keep cross-process throughput responsive

/** Minimum heartbeat refresh interval while holding a cross-process lockfile. */
const MIN_LOCK_HEARTBEAT_INTERVAL_MS = 10; // 10ms floor avoids busy-looping fs.utimes on tiny StaleLockMs values

/** Divisor of `StaleLockMs` controlling how often a live lock holder refreshes its mtime. */
const LOCK_HEARTBEAT_INTERVAL_DIVISOR = 3; // Refresh ~3x per stale window so live holders stay well under StaleLockMs

// ============================================================================
// 1. IN-MEMORY STORE
// ============================================================================

/** Construction options for {@link InMemoryFixtureClaimStore}. */
export interface InMemoryFixtureClaimStoreOptions {
    /** Default lease duration in milliseconds when callers omit `options.LeaseMs`. */
    DefaultLeaseMs?: number;
    /** Optional clock provider for deterministic lease-expiry testing. */
    Now?: () => number;
}

/**
 * Atomic single-process fixture claim store backed by an in-memory map.
 * Scans and transitions execute synchronously without intermediate `await` points,
 * preventing concurrent `Promise.all` callers from claiming the same record.
 */
export class InMemoryFixtureClaimStore implements WorldFixtureClaimStore {
    private readonly records = new Map<string, WorldClaimRecord>();
    private readonly defaultLeaseMs: number;
    private readonly now: () => number;

    constructor(options?: InMemoryFixtureClaimStoreOptions) {
        this.defaultLeaseMs = options?.DefaultLeaseMs ?? DEFAULT_WORLD_CLAIM_LEASE_MS;
        this.now = options?.Now ?? ((): number => Date.now());
    }

    /** Registers a fixture record in memory without overwriting existing records or downgrading canonical ones. */
    public async RegisterPoolRecord(record: WorldClaimRecord): Promise<void> {
        const key = MakeRecordKey(record.EntityName, record.PrimaryKeyID);
        const toInsert = MergePoolRegistration(this.records.get(key), record);
        if (toInsert) {
            this.records.set(key, toInsert);
        }
    }

    /** Atomically claims a single eligible mutable record, invoking `options.Mint` if exhausted. */
    public async Claim(
        entityName: string,
        predicates: WorldClaimPredicates,
        options?: WorldClaimOptions
    ): Promise<WorldClaimHandle> {
        const { OwnerId, LeaseMs } = ResolveClaimOptions(options, undefined, this.defaultLeaseMs);
        const nowMs = this.now();
        const match = FindEligibleInMap(this.records, entityName, predicates, nowMs);
        if (match) {
            const { Updated, ClaimToken } = ApplyClaimTransition(match.Record, OwnerId, LeaseMs, nowMs);
            this.records.set(match.Key, Updated);
            return BuildClaimHandle(this, Updated, ClaimToken);
        }
        if (options?.Mint) {
            const minted = await options.Mint();
            return this.registerAndClaimMinted(minted, OwnerId, LeaseMs);
        }
        throw new WorldPoolExhaustedError(entityName, predicates, CountMutablePoolSize(this.records.values(), entityName));
    }

    /** Atomically claims all nodes in the graph; no state changes occur if any node fails. */
    public async ClaimGraph(
        nodes: ReadonlyArray<WorldClaimGraphNodeSpec>,
        options?: WorldClaimOptions
    ): Promise<Readonly<Record<string, WorldClaimHandle>>> {
        if (nodes.length === 0) {
            return {};
        }
        const { OwnerId, LeaseMs } = ResolveClaimOptions(options, undefined, this.defaultLeaseMs);
        const claimed = ClaimGraphFromMap(this.records, nodes, OwnerId, LeaseMs, this.now());
        const handles: Record<string, WorldClaimHandle> = {};
        for (const item of claimed) {
            handles[item.Alias] = BuildClaimHandle(this, item.Record, item.ClaimToken);
        }
        return handles;
    }

    /** Marks a claimed record as `'mutated'` so it is excluded from expired-lease reclamation. */
    public async MarkMutated(
        entityName: string,
        primaryKeyId: string,
        claimToken: string,
        updatedFields?: WorldClaimPredicates
    ): Promise<void> {
        const key = MakeRecordKey(entityName, primaryKeyId);
        const updated = ApplyTerminalTransition(
            this.records.get(key),
            entityName,
            primaryKeyId,
            claimToken,
            'mutated',
            updatedFields
        );
        this.records.set(key, updated);
    }

    /** Releases a claimed record back to `'released'` with optional field updates. */
    public async Release(
        entityName: string,
        primaryKeyId: string,
        claimToken: string,
        updatedFields?: WorldClaimPredicates
    ): Promise<void> {
        const key = MakeRecordKey(entityName, primaryKeyId);
        const updated = ApplyTerminalTransition(
            this.records.get(key),
            entityName,
            primaryKeyId,
            claimToken,
            'released',
            updatedFields
        );
        this.records.set(key, updated);
    }

    /** Returns a cloned snapshot of a tracked record, or `undefined`. */
    public async GetRecord(entityName: string, primaryKeyId: string): Promise<WorldClaimRecord | undefined> {
        const record = this.records.get(MakeRecordKey(entityName, primaryKeyId));
        return record ? CloneRecord(record) : undefined;
    }

    private registerAndClaimMinted(
        minted: WorldClaimRecord,
        ownerId: string,
        leaseMs: number
    ): WorldClaimHandle {
        if (minted.CanonicalReadOnly) {
            throw new WorldReadOnlyFixtureError(minted.EntityName, minted.PrimaryKeyID);
        }
        const key = MakeRecordKey(minted.EntityName, minted.PrimaryKeyID);
        const existing = this.records.get(key);
        if (existing && (existing.CanonicalReadOnly || existing.Status === 'claimed')) {
            throw new Error(`Minted fixture '${minted.EntityName}' (${minted.PrimaryKeyID}) collides with an existing active or read-only record.`);
        }
        const { Updated, ClaimToken } = ApplyClaimTransition(minted, ownerId, leaseMs, this.now());
        this.records.set(key, Updated);
        return BuildClaimHandle(this, Updated, ClaimToken);
    }
}

// ============================================================================
// 2. CROSS-PROCESS FILE-LEASE STORE
// ============================================================================

/** Construction options for {@link FileLeaseFixtureClaimStore}. */
export interface FileLeaseFixtureClaimStoreOptions {
    /** Default lease duration in milliseconds when callers omit `options.LeaseMs`. */
    DefaultLeaseMs?: number;
    /** Maximum time to wait when acquiring the exclusive lockfile. */
    LockTimeoutMs?: number;
    /** Age threshold after which an orphaned lockfile may be recovered as stale. */
    StaleLockMs?: number;
    /** Initial exponential backoff delay between lockfile acquisition retries. */
    RetryBaseDelayMs?: number;
    /** Maximum exponential backoff delay between lockfile acquisition retries. */
    RetryMaxDelayMs?: number;
    /** Optional clock provider for deterministic lease-expiry testing. */
    Now?: () => number;
}

interface LockFilePayload {
    Token: string;
    Pid: number;
    AcquiredAtMs: number;
}

interface PersistedStateFile {
    Version: 1;
    Records: WorldClaimRecord[];
}

function isNodeErrorCode(error: unknown, code: string): boolean {
    if (typeof error !== 'object' || error === null || !('code' in error)) {
        return false;
    }
    return error.code === code;
}

function delayMs(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

interface StaleLockInspection {
    IsStale: boolean;
    Missing: boolean;
    Token?: string;
    Inode?: number;
}

interface LockHeartbeatHandle {
    Stop(): Promise<void>;
}

/**
 * Cross-process atomic fixture claim store coordinated by an exclusive
 * `O_CREAT | O_EXCL` (`'wx'`) lockfile, serialized stale-lock recovery lock,
 * lock mtime heartbeat, ownership verification, and atomic temp-file + `rename` writes.
 */
export class FileLeaseFixtureClaimStore implements WorldFixtureClaimStore {
    private readonly stateFilePath: string;
    private readonly lockFilePath: string;
    private readonly recoveryLockFilePath: string;
    private readonly defaultLeaseMs: number;
    private readonly lockTimeoutMs: number;
    private readonly staleLockMs: number;
    private readonly retryBaseDelayMs: number;
    private readonly retryMaxDelayMs: number;
    private readonly now: () => number;

    constructor(stateFilePath: string, options?: FileLeaseFixtureClaimStoreOptions) {
        this.stateFilePath = stateFilePath;
        this.lockFilePath = `${stateFilePath}.lock`;
        this.recoveryLockFilePath = `${stateFilePath}.lock.recovery`;
        this.defaultLeaseMs = options?.DefaultLeaseMs ?? DEFAULT_WORLD_CLAIM_LEASE_MS;
        this.lockTimeoutMs = options?.LockTimeoutMs ?? DEFAULT_FILE_LOCK_TIMEOUT_MS;
        this.staleLockMs = options?.StaleLockMs ?? DEFAULT_FILE_STALE_LOCK_MS;
        this.retryBaseDelayMs = options?.RetryBaseDelayMs ?? DEFAULT_FILE_RETRY_BASE_MS;
        this.retryMaxDelayMs = options?.RetryMaxDelayMs ?? DEFAULT_FILE_RETRY_MAX_MS;
        this.now = options?.Now ?? ((): number => Date.now());
    }

    /** Registers a fixture record into the shared state file without overwriting existing records. */
    public async RegisterPoolRecord(record: WorldClaimRecord): Promise<void> {
        await this.withLock(async (lockToken) => {
            const records = await this.readRecordsMap();
            const key = MakeRecordKey(record.EntityName, record.PrimaryKeyID);
            const toInsert = MergePoolRegistration(records.get(key), record);
            if (!toInsert) {
                return;
            }
            records.set(key, toInsert);
            await this.writeRecordsMap(records, lockToken);
        });
    }

    /** Atomically claims a single eligible mutable record across worker processes. */
    public async Claim(
        entityName: string,
        predicates: WorldClaimPredicates,
        options?: WorldClaimOptions
    ): Promise<WorldClaimHandle> {
        const { OwnerId, LeaseMs } = ResolveClaimOptions(options, undefined, this.defaultLeaseMs);
        const claimAttempt = await this.withLock(async (lockToken) => {
            const records = await this.readRecordsMap();
            const nowMs = this.now();
            const match = FindEligibleInMap(records, entityName, predicates, nowMs);
            if (!match) {
                return { PoolSize: CountMutablePoolSize(records.values(), entityName) };
            }
            const { Updated, ClaimToken } = ApplyClaimTransition(match.Record, OwnerId, LeaseMs, nowMs);
            records.set(match.Key, Updated);
            await this.writeRecordsMap(records, lockToken);
            return { Updated, ClaimToken };
        });

        if (claimAttempt.Updated && claimAttempt.ClaimToken) {
            return BuildClaimHandle(this, claimAttempt.Updated, claimAttempt.ClaimToken);
        }
        if (options?.Mint) {
            const minted = await options.Mint();
            return this.registerAndClaimMinted(minted, OwnerId, LeaseMs);
        }
        throw new WorldPoolExhaustedError(entityName, predicates, claimAttempt.PoolSize ?? 0);
    }

    /** Atomically claims an interconnected graph of records under a single cross-process lock. */
    public async ClaimGraph(
        nodes: ReadonlyArray<WorldClaimGraphNodeSpec>,
        options?: WorldClaimOptions
    ): Promise<Readonly<Record<string, WorldClaimHandle>>> {
        if (nodes.length === 0) {
            return {};
        }
        const { OwnerId, LeaseMs } = ResolveClaimOptions(options, undefined, this.defaultLeaseMs);
        const claimed = await this.withLock(async (lockToken) => {
            const records = await this.readRecordsMap();
            const results = ClaimGraphFromMap(records, nodes, OwnerId, LeaseMs, this.now());
            await this.writeRecordsMap(records, lockToken);
            return results;
        });
        const handles: Record<string, WorldClaimHandle> = {};
        for (const item of claimed) {
            handles[item.Alias] = BuildClaimHandle(this, item.Record, item.ClaimToken);
        }
        return handles;
    }

    /** Marks a claimed record as `'mutated'` under the cross-process lock. */
    public async MarkMutated(
        entityName: string,
        primaryKeyId: string,
        claimToken: string,
        updatedFields?: WorldClaimPredicates
    ): Promise<void> {
        await this.withLock(async (lockToken) => {
            const records = await this.readRecordsMap();
            const key = MakeRecordKey(entityName, primaryKeyId);
            const updated = ApplyTerminalTransition(
                records.get(key),
                entityName,
                primaryKeyId,
                claimToken,
                'mutated',
                updatedFields
            );
            records.set(key, updated);
            await this.writeRecordsMap(records, lockToken);
        });
    }

    /** Releases a claimed record back to `'released'` under the cross-process lock. */
    public async Release(
        entityName: string,
        primaryKeyId: string,
        claimToken: string,
        updatedFields?: WorldClaimPredicates
    ): Promise<void> {
        await this.withLock(async (lockToken) => {
            const records = await this.readRecordsMap();
            const key = MakeRecordKey(entityName, primaryKeyId);
            const updated = ApplyTerminalTransition(
                records.get(key),
                entityName,
                primaryKeyId,
                claimToken,
                'released',
                updatedFields
            );
            records.set(key, updated);
            await this.writeRecordsMap(records, lockToken);
        });
    }

    /** Reads a single record snapshot from the shared state file. */
    public async GetRecord(entityName: string, primaryKeyId: string): Promise<WorldClaimRecord | undefined> {
        const records = await this.readRecordsMap();
        const found = records.get(MakeRecordKey(entityName, primaryKeyId));
        return found ? CloneRecord(found) : undefined;
    }

    private async registerAndClaimMinted(
        minted: WorldClaimRecord,
        ownerId: string,
        leaseMs: number
    ): Promise<WorldClaimHandle> {
        if (minted.CanonicalReadOnly) {
            throw new WorldReadOnlyFixtureError(minted.EntityName, minted.PrimaryKeyID);
        }
        const result = await this.withLock(async (lockToken) => {
            const records = await this.readRecordsMap();
            const key = MakeRecordKey(minted.EntityName, minted.PrimaryKeyID);
            const existing = records.get(key);
            if (existing && (existing.CanonicalReadOnly || existing.Status === 'claimed')) {
                throw new Error(`Minted fixture '${minted.EntityName}' (${minted.PrimaryKeyID}) collides with an existing active or read-only record.`);
            }
            const { Updated, ClaimToken } = ApplyClaimTransition(minted, ownerId, leaseMs, this.now());
            records.set(key, Updated);
            await this.writeRecordsMap(records, lockToken);
            return { Updated, ClaimToken };
        });
        return BuildClaimHandle(this, result.Updated, result.ClaimToken);
    }

    private async withLock<T>(operation: (lockToken: string) => Promise<T>): Promise<T> {
        await mkdir(dirname(this.stateFilePath), { recursive: true });
        const lockToken = await this.acquireLock();
        const heartbeat = this.startLockHeartbeat(lockToken);
        try {
            return await operation(lockToken);
        } finally {
            await heartbeat.Stop();
            await this.releaseLockFile(this.lockFilePath, lockToken);
        }
    }

    private startLockHeartbeat(token: string): LockHeartbeatHandle {
        const intervalMs = Math.max(
            MIN_LOCK_HEARTBEAT_INTERVAL_MS,
            Math.floor(this.staleLockMs / LOCK_HEARTBEAT_INTERVAL_DIVISOR)
        );
        let stopped = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let activeTick: Promise<void> | undefined;

        const scheduleNext = (): void => {
            if (stopped) {
                return;
            }
            timer = setTimeout(() => {
                timer = undefined;
                if (stopped) {
                    return;
                }
                activeTick = this.refreshLockMtime(token).finally(() => {
                    activeTick = undefined;
                    scheduleNext();
                });
            }, intervalMs);
            timer.unref?.();
        };

        scheduleNext();
        return {
            async Stop(): Promise<void> {
                stopped = true;
                if (timer !== undefined) {
                    clearTimeout(timer);
                    timer = undefined;
                }
                if (activeTick) {
                    await activeTick;
                }
            },
        };
    }

    private async refreshLockMtime(token: string): Promise<void> {
        try {
            const parsed = await this.readLockPayload(this.lockFilePath);
            if (parsed?.Token === token) {
                const nowDate = new Date();
                await utimes(this.lockFilePath, nowDate, nowDate);
            }
        } catch {
            // Best-effort heartbeat; ownership loss will be caught before rename.
        }
    }

    private async createExclusiveLockFile(filePath: string, token: string): Promise<boolean> {
        const payload: LockFilePayload = {
            Token: token,
            Pid: process.pid,
            AcquiredAtMs: Date.now(),
        };
        try {
            const handle = await open(filePath, 'wx');
            try {
                await handle.writeFile(JSON.stringify(payload), 'utf8');
            } finally {
                await handle.close();
            }
            return true;
        } catch (error) {
            if (isNodeErrorCode(error, 'EEXIST')) {
                return false;
            }
            throw error;
        }
    }

    private async acquireLock(): Promise<string> {
        const token = randomUUID();
        const deadlineMs = Date.now() + this.lockTimeoutMs;
        let attempt = 0;

        while (true) {
            if (await this.createExclusiveLockFile(this.lockFilePath, token)) {
                return token;
            }
            const recovered = await this.tryRecoverStaleLock();
            if (recovered) {
                continue;
            }
            if (Date.now() >= deadlineMs) {
                throw new Error(`Timed out after ${this.lockTimeoutMs}ms waiting for fixture claim lockfile '${this.lockFilePath}'.`);
            }
            const expDelay = Math.min(this.retryMaxDelayMs, this.retryBaseDelayMs * 2 ** Math.min(attempt, 6));
            const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(expDelay / 2)));
            attempt++;
            await delayMs(expDelay + jitter);
        }
    }

    private async inspectStaleLock(): Promise<StaleLockInspection> {
        try {
            const fileStats = await stat(this.lockFilePath);
            if (Date.now() - fileStats.mtimeMs < this.staleLockMs) {
                return { IsStale: false, Missing: false };
            }
            const parsed = await this.readLockPayload(this.lockFilePath);
            if (typeof parsed?.AcquiredAtMs === 'number' && Date.now() - parsed.AcquiredAtMs < this.staleLockMs) {
                return { IsStale: false, Missing: false };
            }
            return {
                IsStale: true,
                Missing: false,
                Token: parsed?.Token,
                Inode: fileStats.ino,
            };
        } catch (error) {
            if (isNodeErrorCode(error, 'ENOENT')) {
                return { IsStale: false, Missing: true };
            }
            return { IsStale: false, Missing: false };
        }
    }

    private async ensureRecoveryLockNotOrphaned(): Promise<void> {
        try {
            const recStats = await stat(this.recoveryLockFilePath);
            const ageMs = Date.now() - recStats.mtimeMs;
            if (ageMs >= this.staleLockMs) {
                throw new Error(
                    `Orphaned fixture claim recovery lockfile '${this.recoveryLockFilePath}' ` +
                    `(age ${Math.round(ageMs)}ms >= stale threshold ${this.staleLockMs}ms). Manual cleanup required.`
                );
            }
        } catch (error) {
            if (isNodeErrorCode(error, 'ENOENT')) {
                return;
            }
            throw error;
        }
    }

    private async tryRecoverStaleLock(): Promise<boolean> {
        // Fast non-destructive check to avoid contending on the recovery lock when the main lock is fresh.
        const preCheck = await this.inspectStaleLock();
        if (!preCheck.IsStale) {
            return preCheck.Missing;
        }

        const recoveryToken = randomUUID();
        const acquiredRecovery = await this.createExclusiveLockFile(this.recoveryLockFilePath, recoveryToken);
        if (!acquiredRecovery) {
            await this.ensureRecoveryLockNotOrphaned();
            return false;
        }

        try {
            const initial = await this.inspectStaleLock();
            if (!initial.IsStale) {
                return initial.Missing;
            }
            // Re-stat and re-read token inside the exclusive recovery lock immediately before unlinking.
            const confirmed = await this.inspectStaleLock();
            if (!confirmed.IsStale) {
                return confirmed.Missing;
            }
            if (confirmed.Token !== initial.Token || confirmed.Inode !== initial.Inode) {
                return false;
            }
            await unlink(this.lockFilePath);
            return true;
        } catch (error) {
            if (isNodeErrorCode(error, 'ENOENT')) {
                return true;
            }
            return false;
        } finally {
            await this.releaseLockFile(this.recoveryLockFilePath, recoveryToken);
        }
    }

    private async readLockPayload(filePath: string): Promise<Partial<LockFilePayload> | undefined> {
        try {
            const raw = await readFile(filePath, 'utf8');
            if (raw.length === 0) {
                return undefined;
            }
            return JSON.parse(raw) as Partial<LockFilePayload>;
        } catch (error) {
            if (isNodeErrorCode(error, 'ENOENT')) {
                throw error;
            }
            return undefined;
        }
    }

    private async assertLockOwnership(token: string): Promise<void> {
        let parsed: Partial<LockFilePayload> | undefined;
        try {
            parsed = await this.readLockPayload(this.lockFilePath);
        } catch (error) {
            if (isNodeErrorCode(error, 'ENOENT')) {
                throw new Error(`Lost ownership of fixture claim lockfile '${this.lockFilePath}' (lockfile missing) before committing state update.`);
            }
            throw error;
        }
        if (parsed?.Token !== token) {
            throw new Error(`Lost ownership of fixture claim lockfile '${this.lockFilePath}' (token mismatch) before committing state update.`);
        }
    }

    private async releaseLockFile(filePath: string, token: string): Promise<void> {
        try {
            const parsed = await this.readLockPayload(filePath);
            if (parsed?.Token === token) {
                await unlink(filePath);
            }
        } catch (error) {
            if (!isNodeErrorCode(error, 'ENOENT')) {
                // Best-effort cleanup; if the lock was already replaced by another owner, leave it untouched.
            }
        }
    }

    private async readRecordsMap(): Promise<Map<string, WorldClaimRecord>> {
        const map = new Map<string, WorldClaimRecord>();
        let raw: string;
        try {
            raw = await readFile(this.stateFilePath, 'utf8');
        } catch (error) {
            if (isNodeErrorCode(error, 'ENOENT')) {
                return map;
            }
            throw error;
        }
        const parsed = JSON.parse(raw) as PersistedStateFile;
        for (const record of parsed.Records) {
            map.set(MakeRecordKey(record.EntityName, record.PrimaryKeyID), CloneRecord(record));
        }
        return map;
    }

    private async writeRecordsMap(records: Map<string, WorldClaimRecord>, lockToken: string): Promise<void> {
        const payload: PersistedStateFile = {
            Version: 1,
            Records: Array.from(records.values()),
        };
        const tmpPath = `${this.stateFilePath}.${process.pid}.${randomUUID()}.tmp`;
        await writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
        try {
            await this.assertLockOwnership(lockToken);
            await rename(tmpPath, this.stateFilePath);
        } catch (error) {
            await unlink(tmpPath).catch(() => undefined);
            throw error;
        }
    }
}
