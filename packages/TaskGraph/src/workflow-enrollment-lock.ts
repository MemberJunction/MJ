/**
 * @fileoverview Mutual exclusion for workflow-enrollment state changes, across workers AND hosts.
 *
 * The unique constraint `UQ_WorkflowEnrollment_Dedup` only protects IDENTICAL derived keys. Several
 * invariants span keys or span a read-then-write, and need real serialization:
 *
 * - **Subject lock** (`AgentID`, `SubjectEntityID`, canonical `SubjectRecordID`, base key) — held
 *   while the worker re-reads a subject's prior enrollments, decides, inserts, starts and links the
 *   graph. Two concurrent `Multiple` / `Cooldown` batches for one subject therefore cannot both see
 *   "nothing live" and both insert a run, and a redelivery cannot resume a row another worker is in
 *   the middle of starting.
 * - **Enrollment lock** (`ID`) — held by every writer of one enrollment row (progress sync, goal
 *   exit, graph linking) around a FRESH reload + guarded write, so a stale `Active` frame can never
 *   overwrite an `Exited Goal` / `Cancelled` that landed after the frame's reader loaded the row.
 *
 * ## How
 *
 * On a transactional SQL provider (`DatabaseProviderBase`, SQL Server or PostgreSQL) the work runs
 * inside an entity transaction that first takes a transaction-scoped application lock —
 * `sp_getapplock … @LockOwner='Transaction'` / `pg_advisory_xact_lock` — so the lock is released
 * exactly when the transaction commits or rolls back, and everything the work writes (the enrollment
 * row, the graph's task rows, the link) commits or rolls back TOGETHER. A failure anywhere inside
 * leaves no orphan: no consumed key, no graph without an enrollment, no enrollment without a graph.
 *
 * Any other provider (a client-side provider, a unit-test double) gets an in-process keyed mutex.
 * That is honest degradation: those providers do not run enrollment workers in a multi-host
 * deployment, and within one process the mutex gives the same serialization.
 *
 * @module @memberjunction/task-graph
 */
import { createHash } from 'node:crypto';
import { DatabaseProviderBase, type IMetadataProvider, RunInEntityTransaction, type UserInfo } from '@memberjunction/core';
import { NormalizeUUID } from '@memberjunction/global';

/**
 * How long a worker waits for a peer holding the same lock. One holder's critical section is one
 * subject's insert + graph submission + link (well under a second normally); 15 s rides out a slow
 * peer, while a wedged one surfaces as a RETRYABLE failure instead of a hung delivery.
 */
export const ENROLLMENT_LOCK_TIMEOUT_MS = 15_000;

/** Hex characters of the SHA-256 digest kept in a lock resource name (SQL Server caps resources at 255). */
const LOCK_DIGEST_HEX_LENGTH = 48;

/** What the locked work learns about how it is being protected. */
export interface EnrollmentLockContext {
    /**
     * `true` when the work runs inside a database transaction: throwing from the work rolls back
     * EVERY write it made. `false` under the in-process mutex, where the work must compensate itself.
     */
    Transactional: boolean;
}

/** Raised when a lock cannot be acquired in time — always a retryable condition. */
export class EnrollmentLockTimeoutError extends Error {
    public constructor(resource: string, detail: string) {
        super(`Timed out acquiring workflow-enrollment lock '${resource}': ${detail}`);
        this.name = 'EnrollmentLockTimeoutError';
    }
}

/** The lock resource serializing every enrollment decision for one subject of one agent and base key. */
export function EnrollmentSubjectLockResource(agentID: string, subjectEntityID: string, canonicalRecordID: string, baseKey: string): string {
    return lockResource('subj', [NormalizeUUID(agentID), NormalizeUUID(subjectEntityID), canonicalRecordID, baseKey]);
}

/** The lock resource serializing every write to one enrollment row. */
export function EnrollmentRowLockResource(enrollmentID: string): string {
    return lockResource('row', [NormalizeUUID(enrollmentID)]);
}

/** Lock resource serializing queued graph materialization and empty-graph cancellation for one parent task. */
export function TaskGraphParentLockResource(parentTaskID: string): string {
    const digest = createHash('sha256').update(NormalizeUUID(parentTaskID)).digest('hex').slice(0, LOCK_DIGEST_HEX_LENGTH);
    return `mj_tg_parent_${digest}`;
}

/** Lock resource serializing waiting-step configuration updates and terminal transitions for one step task. */
export function TaskGraphWaitingStepLockResource(taskID: string): string {
    const digest = createHash('sha256').update(NormalizeUUID(taskID)).digest('hex').slice(0, LOCK_DIGEST_HEX_LENGTH);
    return `mj_tg_wait_${digest}`;
}

function lockResource(kind: string, parts: string[]): string {
    const digest = createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, LOCK_DIGEST_HEX_LENGTH);
    return `mj_wfe_${kind}_${digest}`;
}

/**
 * Runs `work` while holding `resource` exclusively (see the module doc for the two mechanisms).
 * Locks are NOT re-entrant: never take the same resource twice in one call chain.
 */
export async function RunUnderEnrollmentLock<T>(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    resource: string,
    work: (lock: EnrollmentLockContext) => Promise<T>,
): Promise<T> {
    if (provider instanceof DatabaseProviderBase && provider.SupportsEntityTransactions) {
        return RunInEntityTransaction(provider, async () => {
            await AcquireWorkflowTransactionLock(provider, resource, contextUser);
            return work({ Transactional: true });
        });
    }
    const release = await acquireInProcessMutex(resource);
    try {
        return await work({ Transactional: false });
    } finally {
        release();
    }
}

/** Takes a transaction-scoped application lock on the provider's ambient transaction. */
export async function AcquireWorkflowTransactionLock(db: DatabaseProviderBase, resource: string, contextUser: UserInfo): Promise<void> {
    const p0 = db.BuildParameterPlaceholder(0);
    if (db.PlatformKey === 'postgresql') {
        // The `true` scopes the timeout to this transaction, so the shared pool connection is not
        // left with a changed session setting; advisory-lock waits honour `lock_timeout`. This is
        // `SET LOCAL` as a function call: the provider quotes a bare `LOCAL` as an identifier.
        await db.ExecuteSQL(`SELECT set_config('lock_timeout', ${p0}, true)`, [`${ENROLLMENT_LOCK_TIMEOUT_MS}ms`], { isMutation: false, ignoreLogging: true }, contextUser);
        try {
            await db.ExecuteSQL(`SELECT pg_advisory_xact_lock(hashtextextended(${p0}, 0))`, [resource], { isMutation: false, ignoreLogging: true }, contextUser);
        } catch (e) {
            throw new EnrollmentLockTimeoutError(resource, e instanceof Error ? e.message : String(e));
        }
        return;
    }
    const rows = await db.ExecuteSQL<{ LockResult: number | string | boolean | null }>(
        `DECLARE @lockResult INT; ` +
        `EXEC @lockResult = sp_getapplock @Resource = ${p0}, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = ${ENROLLMENT_LOCK_TIMEOUT_MS}; ` +
        `SELECT @lockResult AS LockResult;`,
        [resource],
        { isMutation: false, ignoreLogging: true },
        contextUser,
    );
    const code = ParseAppLockResult(rows?.[0]?.LockResult);
    if (code === null) throw new EnrollmentLockTimeoutError(resource, `sp_getapplock returned no usable result (${String(rows?.[0]?.LockResult)})`);
    if (code < 0) throw new EnrollmentLockTimeoutError(resource, `sp_getapplock returned ${code}`);
}

/** `sp_getapplock` return codes that mean the lock was GRANTED (0 = at once, 1 = after waiting). */
const APP_LOCK_GRANTED_CODES: ReadonlyArray<number> = [0, 1];

/**
 * Parses an `sp_getapplock` return code STRICTLY. `null` for anything that is not an integer — a
 * missing row, `null`, `undefined`, a boolean, an empty / whitespace string — because `Number(null)`,
 * `Number('')` and `Number(false)` are all `0` ("granted") and would let the caller into the critical
 * section without a lock. Any integer outside {@link APP_LOCK_GRANTED_CODES} is returned as a
 * negative failure code. Exported for tests.
 */
export function ParseAppLockResult(raw: number | string | boolean | null | undefined): number | null {
    if (raw === null || raw === undefined || typeof raw === 'boolean') return null;
    if (typeof raw === 'string' && raw.trim() === '') return null;
    const code = Number(raw);
    if (!Number.isInteger(code)) return null;
    return APP_LOCK_GRANTED_CODES.includes(code) ? code : code < 0 ? code : -code;
}

const inProcessQueues = new Map<string, Promise<void>>();

/** FIFO async mutex per resource for providers without transactional SQL. */
async function acquireInProcessMutex(resource: string): Promise<() => void> {
    const previous = inProcessQueues.get(resource) ?? Promise.resolve();
    let releaseCurrent: () => void = () => undefined;
    const current = new Promise<void>((resolve) => {
        releaseCurrent = resolve;
    });
    const tail = previous.then(() => current);
    inProcessQueues.set(resource, tail);
    await previous;
    let released = false;
    return () => {
        if (released) return;
        released = true;
        releaseCurrent();
        if (inProcessQueues.get(resource) === tail) inProcessQueues.delete(resource);
    };
}
