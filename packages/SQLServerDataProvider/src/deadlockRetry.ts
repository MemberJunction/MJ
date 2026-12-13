import { LogStatus } from '@memberjunction/core';

/** SQL Server error number raised when a session is chosen as a deadlock victim (Msg 1205). */
export const SQL_SERVER_DEADLOCK_ERROR_NUMBER = 1205;

/** Default maximum number of retry attempts after an initial SQL Server 1205 deadlock outside an explicit transaction. */
export const DEFAULT_MAX_DEADLOCK_RETRIES = 3;

/** Base backoff delays (ms) per retry attempt before jitter; chosen to clear brief lock contention without stalling requests. */
export const DEFAULT_DEADLOCK_BACKOFF_MS: readonly number[] = Object.freeze([50, 150, 350]);

/** Maximum fractional random jitter (+0%..+50% of base delay) added to backoff delays to desynchronize contending sessions. */
const DEADLOCK_JITTER_RATIO = 0.5;

/** Structural view of errors emitted by `mssql` / `tedious` or wrapped by upstream layers. */
interface SqlErrorCandidate {
  number?: number | string;
  code?: string | number;
  message?: string;
  info?: SqlErrorCandidate | Error | null;
  originalError?: SqlErrorCandidate | Error | null;
  precedingErrors?: ReadonlyArray<SqlErrorCandidate | Error | null>;
  cause?: SqlErrorCandidate | Error | null;
}

/** Configuration options for {@link ExecuteWithDeadlockRetry}. */
export interface DeadlockRetryOptions {
  /** Maximum retry attempts after the initial failure (defaults to {@link DEFAULT_MAX_DEADLOCK_RETRIES}). */
  MaxRetries?: number;
  /** Base backoff schedule in milliseconds per retry attempt (defaults to {@link DEFAULT_DEADLOCK_BACKOFF_MS}). */
  BackoffMs?: readonly number[];
  /** Human-readable operation description included in retry warning logs. */
  OperationLabel?: string;
  /** Optional delay implementation (defaults to `setTimeout`), injectable for deterministic tests. */
  DelayFn?: (delayMs: number) => Promise<void>;
  /** Optional RNG returning `[0, 1)` (defaults to `Math.random`), injectable for deterministic tests. */
  RandomFn?: () => number;
  /** Optional hook invoked right before sleeping for a retry attempt. */
  OnRetry?: (attempt: number, maxRetries: number, delayMs: number, error: unknown) => void;
}

const DEADLOCK_MESSAGE_PATTERNS: readonly RegExp[] = [
  /deadlock victim/i,
  /was deadlocked on\b/i,
  /\b(?:error|msg)\s+1205\b/i,
];

function stripEchoedQuery(message: string): string {
  const queryEchoIdx = message.indexOf('\n    Query:');
  return queryEchoIdx >= 0 ? message.slice(0, queryEchoIdx) : message;
}

function matchesDeadlockMessage(message: string): boolean {
  const serverText = stripEchoedQuery(message);
  return DEADLOCK_MESSAGE_PATTERNS.some((pattern) => pattern.test(serverText));
}

function isDeadlockErrorNumber(value: unknown): boolean {
  return value === SQL_SERVER_DEADLOCK_ERROR_NUMBER || value === String(SQL_SERVER_DEADLOCK_ERROR_NUMBER);
}

function isSqlServerDeadlockErrorInternal(error: unknown, visited: WeakSet<object>): boolean {
  if (error === null || error === undefined) {
    return false;
  }
  if (typeof error === 'string') {
    return matchesDeadlockMessage(error);
  }
  if (typeof error !== 'object') {
    return false;
  }
  if (visited.has(error)) {
    return false;
  }
  visited.add(error);

  const candidate = error as SqlErrorCandidate;
  if (isDeadlockErrorNumber(candidate.number)) {
    return true;
  }
  if (typeof candidate.message === 'string' && matchesDeadlockMessage(candidate.message)) {
    return true;
  }
  if (candidate.info && isSqlServerDeadlockErrorInternal(candidate.info, visited)) {
    return true;
  }
  if (candidate.originalError && isSqlServerDeadlockErrorInternal(candidate.originalError, visited)) {
    return true;
  }
  if (candidate.cause && isSqlServerDeadlockErrorInternal(candidate.cause, visited)) {
    return true;
  }
  if (Array.isArray(candidate.precedingErrors)) {
    for (const preceding of candidate.precedingErrors) {
      if (isSqlServerDeadlockErrorInternal(preceding, visited)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Returns `true` when `error` represents a transient SQL Server deadlock (`Error 1205`),
 * inspecting top-level `number`, nested `info` / `originalError` / `cause`, `precedingErrors`,
 * and the server-message fallback (ignoring any echoed SQL query text).
 */
export function IsSqlServerDeadlockError(error: unknown): boolean {
  return isSqlServerDeadlockErrorInternal(error, new WeakSet<object>());
}

/**
 * Computes the jittered backoff delay in milliseconds for zero-based `retryIndex`.
 */
export function ComputeDeadlockRetryDelayMs(
  retryIndex: number,
  backoffMs: readonly number[] = DEFAULT_DEADLOCK_BACKOFF_MS,
  randomFn: () => number = Math.random
): number {
  const schedule = backoffMs.length > 0 ? backoffMs : DEFAULT_DEADLOCK_BACKOFF_MS;
  const clampedIndex = Math.max(0, Math.min(retryIndex, schedule.length - 1));
  const baseMs = Math.max(0, schedule[clampedIndex]);
  const rawRandom = randomFn();
  const unitRandom = Number.isFinite(rawRandom) ? Math.max(0, Math.min(1, rawRandom)) : 0;
  return Math.round(baseMs * (1 + unitRandom * DEADLOCK_JITTER_RATIO));
}

function summarizeErrorForLog(error: unknown): string {
  if (error instanceof Error) {
    return stripEchoedQuery(error.message).replace(/\s+/g, ' ').trim();
  }
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const msg = (error as { message?: unknown }).message;
    if (typeof msg === 'string') {
      return stripEchoedQuery(msg).replace(/\s+/g, ' ').trim();
    }
  }
  return String(error);
}

function defaultDelay(delayMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, delayMs);
  });
}

/**
 * Executes an idempotent, **auto-commit** SQL operation with bounded exponential backoff + jitter
 * when SQL Server selects it as a deadlock victim (`Error 1205`).
 *
 * Callers MUST NOT invoke this for individual statements inside an explicit multi-statement
 * transaction — SQL Server aborts the entire transaction on Error 1205, so inner retries would
 * break atomicity.
 */
export async function ExecuteWithDeadlockRetry<T>(
  operation: (attemptIndex: number) => Promise<T>,
  options?: DeadlockRetryOptions
): Promise<T> {
  const maxRetries = Math.max(0, options?.MaxRetries ?? DEFAULT_MAX_DEADLOCK_RETRIES);
  const backoffMs = options?.BackoffMs ?? DEFAULT_DEADLOCK_BACKOFF_MS;
  const delayFn = options?.DelayFn ?? defaultDelay;
  const randomFn = options?.RandomFn ?? Math.random;
  const labelSuffix = options?.OperationLabel ? ` (${options.OperationLabel})` : '';

  let attempt = 0;
  while (true) {
    try {
      return await operation(attempt);
    } catch (error: unknown) {
      if (attempt >= maxRetries || !IsSqlServerDeadlockError(error)) {
        throw error;
      }
      const delayMs = ComputeDeadlockRetryDelayMs(attempt, backoffMs, randomFn);
      const retryNumber = attempt + 1;
      if (options?.OnRetry) {
        options.OnRetry(retryNumber, maxRetries, delayMs, error);
      } else {
        LogStatus(
          `[SQLServerDataProvider] SQL Server deadlock (Error 1205) on auto-commit statement${labelSuffix}; ` +
          `retrying attempt ${retryNumber}/${maxRetries} after ${delayMs}ms. Error: ${summarizeErrorForLog(error)}`
        );
      }
      await delayFn(delayMs);
      attempt++;
    }
  }
}
