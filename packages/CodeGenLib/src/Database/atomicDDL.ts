import type { DatabasePlatform } from '@memberjunction/sql-dialect';
import { ComputeDeadlockRetryDelayMs, IsSqlServerDeadlockError } from '@memberjunction/sqlserver-dataprovider';
import type { CodeGenConnection } from './codeGenDatabaseProvider';
import { LogWarning } from '../Misc/status_logging';

/** SQLSTATE PostgreSQL raises for the session it cancels to break a deadlock (`deadlock_detected`). */
const POSTGRESQL_DEADLOCK_SQLSTATE = '40P01';

/**
 * Wait before each retry, in milliseconds; its length is the number of retries. Longer than the data provider's
 * per-request schedule because the other side is usually background maintenance (autovacuum, a statistics update),
 * and a deploy step can afford to let that finish.
 */
const DDL_DEADLOCK_BACKOFF_MS: readonly number[] = [250, 1000, 3000];

/** Outcome of {@link ApplyDDLAtomically}. A failed apply left the database as it was. */
export interface AtomicDDLResult {
    readonly Applied: boolean;
    readonly ErrorMessage?: string;
}

/** Settings for {@link ApplyDDLAtomically}. */
export interface AtomicDDLOptions {
    /** What is being applied, for the retry message, e.g. `RLS policies for 'MJ: Users'`. */
    Label: string;
    /** Waits between attempts. Defaults to `setTimeout`; tests replace it. */
    DelayFn?: (delayMs: number) => Promise<void>;
}

interface DDLAttempt extends AtomicDDLResult {
    readonly Error?: unknown;
}

function getErrorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

function wait(delayMs: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, delayMs));
}

/** True when the database cancelled this session to break a deadlock, so the same statements can succeed next time. */
export function IsDeadlockError(err: unknown, platform: DatabasePlatform): boolean {
    if (platform === 'sqlserver') {
        return IsSqlServerDeadlockError(err);
    }
    return typeof err === 'object' && err !== null && 'code' in err && err.code === POSTGRESQL_DEADLOCK_SQLSTATE;
}

async function runBatches(
    runner: { query: (sql: string) => Promise<unknown> },
    batches: readonly string[],
    commit?: () => Promise<void>
): Promise<DDLAttempt> {
    try {
        for (const batch of batches) {
            await runner.query(batch);
        }
        await commit?.();
        return { Applied: true };
    } catch (err) {
        return { Applied: false, ErrorMessage: getErrorMessage(err), Error: err };
    }
}

async function runInTransaction(
    conn: CodeGenConnection,
    batches: readonly string[],
    platform: DatabasePlatform
): Promise<DDLAttempt> {
    const tx = await conn.beginTransaction();
    const attempt = await runBatches(tx, batches, () => tx.commit());
    if (attempt.Applied) {
        return attempt;
    }
    try {
        await tx.rollback();
    } catch (rollbackErr) {
        // The server has already rolled back a deadlock victim, so the driver may refuse a second rollback.
        if (!IsDeadlockError(attempt.Error, platform)) {
            LogWarning(`   DDL rollback warning: ${getErrorMessage(rollbackErr)}`);
        }
    }
    return attempt;
}

/**
 * Applies generated DDL in one transaction, splitting on `GO` for SQL Server.
 *
 * When the database picks this session as a deadlock victim, the whole transaction is rolled back and run again
 * after a short wait. Any other error is returned at once. Without transaction support there is nothing to roll
 * back to, so the DDL runs once.
 */
export async function ApplyDDLAtomically(
    conn: CodeGenConnection,
    ddl: string,
    platform: DatabasePlatform,
    options: AtomicDDLOptions
): Promise<AtomicDDLResult> {
    const batches = platform === 'sqlserver'
        ? ddl.split(/^\s*GO\s*$/gim).map((b) => b.trim()).filter((b) => b.length > 0)
        : [ddl];

    if (typeof conn.beginTransaction !== 'function') {
        const { Applied, ErrorMessage } = await runBatches(conn, batches);
        return { Applied, ErrorMessage };
    }

    const delay = options.DelayFn ?? wait;
    const maxRetries = DDL_DEADLOCK_BACKOFF_MS.length;
    for (let retry = 0; ; retry++) {
        const { Applied, ErrorMessage, Error: cause } = await runInTransaction(conn, batches, platform);
        if (Applied || retry >= maxRetries || !IsDeadlockError(cause, platform)) {
            return { Applied, ErrorMessage };
        }
        const delayMs = ComputeDeadlockRetryDelayMs(retry, DDL_DEADLOCK_BACKOFF_MS);
        LogWarning(`   Deadlock while applying ${options.Label}; retry ${retry + 1} of ${maxRetries} in ${delayMs} ms.`);
        await delay(delayMs);
    }
}
