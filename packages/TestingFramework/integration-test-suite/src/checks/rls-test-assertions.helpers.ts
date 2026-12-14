/**
 * Shared typed database and caller-SQL rejection assertion helpers (F5) used across
 * the RLS integration test suites (`IT217`, `IT218`, `IT220`).
 */
import { GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { RLSSessionContext, UserInfo } from '@memberjunction/core';
import { Assert, AssertEqual } from '@memberjunction/testing-integration';

const SQLSERVER_TRIGGER_ERROR_NUMBER = 51002; // THROW error code emitted by MJ immutable ownership triggers
const SQLSERVER_RLS_BLOCK_ERROR_NUMBER = 33504; // SQL Server security policy block predicate rejection
const PG_INSUFFICIENT_PRIVILEGE_CODE = '42501'; // PostgreSQL ERRCODE for RLS policy / trigger / ACL permission denials
const OWNERSHIP_TRIGGER_MESSAGE_PATTERN =
    /(?:cannot be modified|only modify resolution or status|only the conversation owner|may only be bound to|may only be detached by|soft-deleted)/i;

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
            /row-level security policy/i.test(fullMessage) || OWNERSHIP_TRIGGER_MESSAGE_PATTERN.test(fullMessage);
        Assert(
            isPolicyOrTriggerText,
            `${label}: expected PostgreSQL RLS policy or ownership-trigger message under SQLSTATE 42501, got: ${fullMessage}`
        );
    } else {
        const matchedNumber = allowedSQLServerNumbers.some(n => numbers.includes(n));
        Assert(
            matchedNumber,
            `${label}: expected SQL Server error in [${allowedSQLServerNumbers.join(',')}], got numbers=[${numbers.join(',')}] (${fullMessage})`
        );
        const matchedRLSBlock =
            numbers.includes(SQLSERVER_RLS_BLOCK_ERROR_NUMBER) && /block predicate/i.test(fullMessage);
        const matchedTrigger =
            numbers.includes(SQLSERVER_TRIGGER_ERROR_NUMBER) && OWNERSHIP_TRIGGER_MESSAGE_PATTERN.test(fullMessage);
        Assert(
            matchedRLSBlock || matchedTrigger,
            `${label}: SQL Server error [${numbers.join(',')}] did not carry expected RLS block-predicate or ownership-trigger message: ${fullMessage}`
        );
    }
}

/**
 * Physically purges soft-deleted `MJ: Conversations` rows matching `convWhereClause` along with
 * their child rows so temporary test `User`/`Project` teardown deletes cleanly under true soft-delete
 * (`DeleteType = 'Soft'`, `CascadeDeletes = false`). Runs under `sysUser` bypass context.
 */
export async function PurgeSoftDeletedTestConversations(
    provider: GenericDatabaseProvider,
    sysUser: UserInfo,
    isPG: boolean,
    coreSchema: string,
    convWhereClause: string
): Promise<void> {
    const q = (tbl: string) => (isPG ? `"${coreSchema}"."${tbl}"` : `[${coreSchema}].[${tbl}]`);
    const c = (col: string) => (isPG ? `"${col}"` : `[${col}]`);
    const convSubquery = `SELECT ${c('ID')} FROM ${q('Conversation')} WHERE ${convWhereClause}`;
    const detailSubquery = `SELECT ${c('ID')} FROM ${q('ConversationDetail')} WHERE ${c('ConversationID')} IN (${convSubquery})`;
    const artifactSubquery = `SELECT ${c('ID')} FROM ${q('ConversationArtifact')} WHERE ${c('ConversationID')} IN (${convSubquery})`;

    const statements = [
        // 1. Null nullable FK references pointing at ConversationDetail / Conversation
        `UPDATE ${q('AgentChannelParticipant')} SET ${c('LastSeenDetailID')} = NULL WHERE ${c('LastSeenDetailID')} IN (${detailSubquery})`,
        `UPDATE ${q('AIAgentContextItem')} SET ${c('ConversationDetailID')} = NULL WHERE ${c('ConversationDetailID')} IN (${detailSubquery})`,
        `UPDATE ${q('AIAgentExample')} SET ${c('SourceConversationID')} = NULL, ${c('SourceConversationDetailID')} = NULL WHERE ${c('SourceConversationID')} IN (${convSubquery}) OR ${c('SourceConversationDetailID')} IN (${detailSubquery})`,
        `UPDATE ${q('AIAgentLearningCycleProposalSource')} SET ${c('SourceConversationDetailID')} = NULL WHERE ${c('SourceConversationDetailID')} IN (${detailSubquery})`,
        `UPDATE ${q('AIAgentNote')} SET ${c('SourceConversationID')} = NULL, ${c('SourceConversationDetailID')} = NULL WHERE ${c('SourceConversationID')} IN (${convSubquery}) OR ${c('SourceConversationDetailID')} IN (${detailSubquery})`,
        `UPDATE ${q('AIAgentRun')} SET ${c('ConversationID')} = NULL, ${c('ConversationDetailID')} = NULL WHERE ${c('ConversationID')} IN (${convSubquery}) OR ${c('ConversationDetailID')} IN (${detailSubquery})`,
        `UPDATE ${q('Task')} SET ${c('ConversationDetailID')} = NULL WHERE ${c('ConversationDetailID')} IN (${detailSubquery})`,
        `UPDATE ${q('WorkActivity')} SET ${c('ConversationDetailID')} = NULL WHERE ${c('ConversationDetailID')} IN (${detailSubquery})`,
        // 2. Delete non-null ConversationDetail children
        `DELETE FROM ${q('ConversationCompactionRun')} WHERE ${c('ConversationDetailID')} IN (${detailSubquery})`,
        `DELETE FROM ${q('ConversationDetailRating')} WHERE ${c('ConversationDetailID')} IN (${detailSubquery})`,
        `DELETE FROM ${q('ConversationDetailAttachment')} WHERE ${c('ConversationDetailID')} IN (${detailSubquery})`,
        `DELETE FROM ${q('ConversationDetailArtifact')} WHERE ${c('ConversationDetailID')} IN (${detailSubquery})`,
        // 3. Clear self/sibling references on ConversationDetail and delete ConversationDetail
        `UPDATE ${q('ConversationDetail')} SET ${c('ParentID')} = NULL, ${c('BranchID')} = NULL, ${c('ArtifactID')} = NULL, ${c('ArtifactVersionID')} = NULL WHERE ${c('ConversationID')} IN (${convSubquery})`,
        `DELETE FROM ${q('ConversationDetail')} WHERE ${c('ConversationID')} IN (${convSubquery})`,
        // 4. Clear self-references on ConversationBranch and delete ConversationBranch
        `UPDATE ${q('ConversationBranch')} SET ${c('ParentBranchID')} = NULL WHERE ${c('ConversationID')} IN (${convSubquery})`,
        `DELETE FROM ${q('ConversationBranch')} WHERE ${c('ConversationID')} IN (${convSubquery})`,
        // 5. Delete ConversationArtifact children before ConversationArtifact
        `DELETE FROM ${q('ConversationArtifactPermission')} WHERE ${c('ConversationArtifactID')} IN (${artifactSubquery})`,
        `DELETE FROM ${q('ConversationArtifactVersion')} WHERE ${c('ConversationArtifactID')} IN (${artifactSubquery})`,
        `DELETE FROM ${q('ConversationArtifact')} WHERE ${c('ConversationID')} IN (${convSubquery})`,
        // 6. Delete remaining non-null Conversation children and IS-A subtypes (leaves first)
        `DELETE FROM ${q('ConversationSkill')} WHERE ${c('ConversationID')} IN (${convSubquery})`,
        `DELETE FROM ${q('AgentChannelParticipant')} WHERE ${c('AgentChannelID')} IN (${convSubquery})`,
        `DELETE FROM ${q('AgentChannel')} WHERE ${c('ID')} IN (${convSubquery})`,
        `DELETE FROM ${q('FieldSuggestion')} WHERE ${c('ID')} IN (${convSubquery})`,
        `DELETE FROM ${q('Comment')} WHERE ${c('ID')} IN (${convSubquery})`,
        // 7. Null remaining nullable Conversation references and self-references
        `UPDATE ${q('AIAgentSession')} SET ${c('ConversationID')} = NULL WHERE ${c('ConversationID')} IN (${convSubquery})`,
        `UPDATE ${q('AIAgentUserPolicy')} SET ${c('HomeConversationID')} = NULL WHERE ${c('HomeConversationID')} IN (${convSubquery})`,
        `UPDATE ${q('Meeting')} SET ${c('ConversationID')} = NULL WHERE ${c('ConversationID')} IN (${convSubquery})`,
        `UPDATE ${q('UserRoutine')} SET ${c('ConversationID')} = NULL WHERE ${c('ConversationID')} IN (${convSubquery})`,
        `UPDATE ${q('Conversation')} SET ${c('ParentID')} = NULL WHERE ${c('ParentID')} IN (${convSubquery})`,
        `UPDATE ${q('Conversation')} SET ${c('LastConversationID')} = NULL WHERE ${c('LastConversationID')} IN (${convSubquery})`,
        // 8. Delete the soft-deleted Conversation row(s)
        `DELETE FROM ${q('Conversation')} WHERE ${convWhereClause}`,
    ];

    const prevStamp = provider.EnableRLSSessionStamping;
    provider.EnableRLSSessionStamping = true;
    try {
        await RLSSessionContext.Instance.RunWithUser(sysUser, async () => {
            for (const stmt of statements) {
                await provider.ExecuteSQL(
                    stmt,
                    undefined,
                    { description: 'Purge soft-deleted test Conversation', isMutation: true, ignoreLogging: true },
                    sysUser
                );
            }
        });
    } finally {
        provider.EnableRLSSessionStamping = prevStamp;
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
        /^(?:Invalid ExtraFilter|Invalid OrderBy|Invalid caller SQL|Invalid ad-hoc SQL|Invalid data context SQL|Invalid stored query|RenderPipeline:|SafetyGate:|Caller SQL|Ad-hoc SQL|Data context SQL|Stored query)/i.test(
            e.message
        ) ||
        /(?:unfiltered RLS wrapper|RLS-protected base table|cannot be queried directly|statement separator|forbidden SQL function|forbidden function|multiple statements|only SELECT|read-only|may not reference|may not call|must reference entity base view|disallowed in caller SQL|session context|RLS-scoped entity|row-level-security filtered for you|enforces row-level access via server RunView hooks|fields you are not permitted to read|D41 blind-sample holdout store|internal record-access index entity)/i.test(
            e.message
        );
    Assert(
        isQuerySafetyError || isScreenRefusal,
        `${label}: expected QuerySafetyError or explicit caller-SQL screen refusal, got (${e.name}: ${e.message})`
    );
}

/**
 * Executes an intentional negative unstamped fail-closed probe against `provider` without
 * tripping the bundle-wide `rls-stamping-census` oracle (`MJ_RLS_STAMPING_CENSUS=1`), while
 * still verifying that `provider.OnUnstampedRLSStatement` DOES fire on the unstamped path
 * when `ExpectObserved !== false` and restoring the prior observer in `finally`.
 */
export async function RunIntentionalUnstampedProbe<T>(
    provider: GenericDatabaseProvider,
    fn: () => Promise<T>,
    options?: {
        readonly Label?: string;
        readonly ExpectObserved?: boolean;
    }
): Promise<T> {
    const prevHook = provider.OnUnstampedRLSStatement;
    const observed: string[] = [];
    provider.OnUnstampedRLSStatement = (callerLabel: string) => {
        observed.push(callerLabel);
    };
    try {
        const result = await fn();
        if (options?.ExpectObserved !== false && provider.EnableRLSSessionStamping) {
            Assert(
                observed.length > 0,
                `${options?.Label ?? 'RunIntentionalUnstampedProbe'}: expected OnUnstampedRLSStatement to observe the deliberate unstamped probe`
            );
        }
        return result;
    } finally {
        provider.OnUnstampedRLSStatement = prevHook;
    }
}
