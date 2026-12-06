/**
 * Shared typed database and caller-SQL rejection assertion helpers (F5) used across
 * the RLS integration test suites (`IT217`, `IT218`, `IT220`).
 */
import { Assert, AssertEqual } from '@memberjunction/testing-integration';

const SQLSERVER_TRIGGER_ERROR_NUMBER = 51002; // THROW error code emitted by MJ immutable ownership triggers
const SQLSERVER_RLS_BLOCK_ERROR_NUMBER = 33504; // SQL Server security policy block predicate rejection
const PG_INSUFFICIENT_PRIVILEGE_CODE = '42501'; // PostgreSQL ERRCODE for RLS policy / trigger / ACL permission denials

interface DatabaseErrorShape {
    readonly number?: number;
    readonly code?: string;
    readonly message?: string;
    readonly originalError?: {
        readonly info?: { readonly number?: number; readonly message?: string };
        readonly number?: number;
        readonly message?: string;
    };
    readonly precedingErrors?: ReadonlyArray<{ readonly number?: number; readonly message?: string }>;
}

function extractDBErrorDetails(err: unknown): { numbers: number[]; pgCode: string; fullMessage: string } {
    const e = err as DatabaseErrorShape;
    const fullMessage = [
        e.message,
        e.originalError?.message,
        e.originalError?.info?.message,
        ...(e.precedingErrors ?? []).map(pe => pe.message),
    ]
        .filter((s): s is string => typeof s === 'string' && s.length > 0)
        .join(' | ');
    const numbers = [
        e.number,
        e.originalError?.number,
        e.originalError?.info?.number,
        ...(e.precedingErrors ?? []).map(pe => pe.number),
    ].filter((n): n is number => typeof n === 'number');
    return { numbers, pgCode: e.code ?? '', fullMessage };
}

/**
 * Extracts the database engine error code/number and full error text from an mssql/pg rejection
 * and asserts that the rejection came from the specific expected trigger or permission rule.
 */
export function AssertSpecificDBRejection(
    err: unknown,
    isPG: boolean,
    expectedMessagePart: string,
    label: string
): void {
    Assert(err !== null && err !== undefined, `${label}: expected specific DB error, but operation succeeded!`);
    const { numbers, pgCode, fullMessage } = extractDBErrorDetails(err);

    if (isPG) {
        AssertEqual(
            pgCode,
            PG_INSUFFICIENT_PRIVILEGE_CODE,
            `${label}: expected PostgreSQL SQLSTATE ${PG_INSUFFICIENT_PRIVILEGE_CODE}, got '${pgCode}' (${fullMessage})`
        );
    } else {
        Assert(
            numbers.includes(SQLSERVER_TRIGGER_ERROR_NUMBER),
            `${label}: expected SQL Server error ${SQLSERVER_TRIGGER_ERROR_NUMBER}, got numbers=[${numbers.join(',')}] (${fullMessage})`
        );
    }
    Assert(
        fullMessage.toLowerCase().includes(expectedMessagePart.toLowerCase()),
        `${label}: expected error text containing '${expectedMessagePart}', got: ${fullMessage}`
    );
}

/**
 * F5: Asserts that a raw-SQL write rejection came specifically from a database RLS policy
 * (SQL Server 33504 / PostgreSQL 42501) or an MJ immutable-ownership trigger (SQL Server 51002 /
 * PostgreSQL 42501) — never from a NOT NULL (515/23502), FK/CHECK (547/23503/23514), or syntax error.
 */
export function AssertRLSBlockOrTriggerRejection(
    err: unknown,
    isPG: boolean,
    label: string,
    allowedSQLServerNumbers: readonly number[] = [SQLSERVER_RLS_BLOCK_ERROR_NUMBER, SQLSERVER_TRIGGER_ERROR_NUMBER]
): void {
    Assert(err !== null && err !== undefined, `${label}: expected RLS/trigger DB rejection, but operation succeeded!`);
    const { numbers, pgCode, fullMessage } = extractDBErrorDetails(err);
    if (isPG) {
        AssertEqual(
            pgCode,
            PG_INSUFFICIENT_PRIVILEGE_CODE,
            `${label}: expected PostgreSQL RLS/trigger SQLSTATE ${PG_INSUFFICIENT_PRIVILEGE_CODE}, got '${pgCode}' (${fullMessage})`
        );
        const isPolicyOrTriggerText =
            /(?:row-level security policy|cannot be modified|only modify resolution or status|only the conversation owner|may only be bound to|may only be detached by)/i.test(
                fullMessage
            );
        Assert(
            isPolicyOrTriggerText,
            `${label}: expected PostgreSQL RLS policy or ownership-trigger message under SQLSTATE 42501, got: ${fullMessage}`
        );
    } else {
        const matched = allowedSQLServerNumbers.some(n => numbers.includes(n));
        Assert(
            matched,
            `${label}: expected SQL Server error in [${allowedSQLServerNumbers.join(',')}], got numbers=[${numbers.join(',')}] (${fullMessage})`
        );
    }
}

/**
 * F5: Asserts that a database error matches one of the specific expected SQL Server error numbers
 * or PostgreSQL SQLSTATE codes (e.g., division-by-zero 8134/22012, FK 547/23503, unique 2601/2627/23505, CHECK 547/23514).
 */
export function AssertSpecificSQLStateOrNumber(
    err: unknown,
    isPG: boolean,
    expectedSSNumbers: readonly number[],
    expectedPGCodes: readonly string[],
    label: string
): void {
    Assert(err !== null && err !== undefined, `${label}: expected specific DB error, but operation succeeded!`);
    const { numbers, pgCode, fullMessage } = extractDBErrorDetails(err);
    if (isPG) {
        Assert(
            expectedPGCodes.includes(pgCode),
            `${label}: expected PostgreSQL SQLSTATE in [${expectedPGCodes.join(',')}], got '${pgCode}' (${fullMessage})`
        );
    } else {
        const matched = expectedSSNumbers.some(n => numbers.includes(n));
        Assert(
            matched,
            `${label}: expected SQL Server error in [${expectedSSNumbers.join(',')}], got numbers=[${numbers.join(',')}] (${fullMessage})`
        );
    }
}

/**
 * F5 (I5): Asserts that a caller-SQL screen / SafetyGate rejection threw `QuerySafetyError` or
 * an explicit `ClientClauseScreen` / `SafetyGate` security refusal message (never an unrelated error).
 */
export function AssertCallerSQLRefusal(err: unknown, label: string): void {
    Assert(err instanceof Error, `${label}: expected caller-SQL safety rejection Error, got ${String(err)}`);
    const e = err as Error;
    const isQuerySafetyError = e.name === 'QuerySafetyError';
    const isScreenRefusal =
        /^(?:Invalid ExtraFilter|Invalid OrderBy|Invalid caller SQL|RenderPipeline:|SafetyGate:|Caller SQL|Ad-hoc SQL|Data context SQL|Stored query)/i.test(
            e.message
        ) ||
        /(?:unfiltered RLS wrapper|RLS-protected base table|cannot be queried directly|statement separator|forbidden SQL function|forbidden function|multiple statements|only SELECT|read-only|may not reference|may not call|must reference entity base view|disallowed in caller SQL|session context|RLS-scoped entity)/i.test(
            e.message
        );
    Assert(
        isQuerySafetyError || isScreenRefusal,
        `${label}: expected QuerySafetyError or explicit caller-SQL screen refusal, got (${e.name}: ${e.message})`
    );
}
